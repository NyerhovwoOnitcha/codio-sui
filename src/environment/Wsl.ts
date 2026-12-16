import { ChildProcess, execFileSync, spawn } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { dirname, join } from 'path';
import IDeviceParser from './IDeviceParser';
import IPlatform from './IPlatform';

/** How many times to try starting ffmpeg.exe before giving up (WSL interop can fail intermittently). */
const START_ATTEMPTS = 3;
/** How long to wait for ffmpeg.exe to report captured audio before treating the attempt as failed. */
const START_TIMEOUT_MS = 8000;

/**
 * Detect if running inside Windows Subsystem for Linux.
 * @returns True when running in WSL.
 */
export function isWsl(): boolean {
  if (process.env.WSL_DISTRO_NAME) {
    return true;
  }
  try {
    return /microsoft/i.test(readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
}

/**
 * Convert a Windows path to a WSL path or the reverse.
 * @param path Path to convert.
 * @param toWindows True to convert to a Windows path, false to convert to a WSL path.
 */
function wslpath(path: string, toWindows: boolean): string {
  return execFileSync('wslpath', [toWindows ? '-w' : '-u', path], { encoding: 'utf8' }).trim();
}

/**
 * Find the Windows ffmpeg.exe so audio can be captured natively instead of
 * through WSLg's PulseAudio/RDP bridge, which drops audio and breaks after sleep.
 * @param configuredPath Optional user configured path, Windows or WSL style.
 * @returns WSL path to ffmpeg.exe or undefined when not found.
 */
export function findWindowsFFmpeg(configuredPath?: string): string | undefined {
  const candidates: Array<() => string> = [];

  if (configuredPath) {
    candidates.push(() =>
      /^[a-zA-Z]:\\|^\\\\/.test(configuredPath) ? wslpath(configuredPath, false) : configuredPath,
    );
  }
  candidates.push(() => execFileSync('which', ['ffmpeg.exe'], { encoding: 'utf8' }).trim());
  candidates.push(() => {
    const out = execFileSync('where.exe', ['ffmpeg.exe'], { encoding: 'utf8', cwd: '/mnt/c', timeout: 15000 });
    return wslpath(out.split(/\r?\n/)[0].trim(), false);
  });

  for (const candidate of candidates) {
    try {
      const path = candidate();
      if (path && existsSync(path)) {
        return path;
      }
    } catch (error) {
      console.log('findWindowsFFmpeg candidate failed', error.message);
    }
  }

  return undefined;
}

/**
 * Platform for VS Code connected to WSL: the extension runs in Linux but audio
 * is recorded and played by the Windows ffmpeg.exe and ffplay.exe through interop.
 */
export default class Wsl implements IPlatform {
  readonly pausesBySegments = true;
  private ffmpegPath: string;
  private ffplayPath: string;

  constructor(ffmpegPath: string) {
    this.ffmpegPath = ffmpegPath;
    const ffplay = join(dirname(ffmpegPath), 'ffplay.exe');
    this.ffplayPath = existsSync(ffplay) ? ffplay : 'ffplay.exe';
  }

  public async resolveDependencies(): Promise<boolean> {
    return true;
  }

  /**
   * Record from given DirectShow device. Resolves once audio is actually being
   * captured, retrying when WSL interop fails to start the Windows process.
   * @returns Child process, its PID, the epoch time in ms of the first captured sample
   * and a function returning how many ms of audio have been captured so far.
   */
  public async record(inputDevice: string, filePath: string): Promise<[ChildProcess, number, number, () => number]> {
    const winPath = wslpath(filePath, true);
    let lastError = '';

    for (let attempt = 1; attempt <= START_ATTEMPTS; attempt++) {
      try {
        const [cp, startedAt, capturedMs] = await this.startCapture(inputDevice, winPath);
        return [cp, cp.pid, startedAt, capturedMs];
      } catch (error) {
        lastError = String(error);
        console.warn(`WSL audio start attempt ${attempt} failed:`, lastError);
      }
    }

    throw new Error(`Could not start Windows ffmpeg to record audio: ${lastError}`);
  }

  /**
   * Spawn ffmpeg.exe and wait for its first progress report showing audio captured.
   * @returns Child process, epoch time in ms of the first captured sample and captured ms getter.
   */
  private startCapture(inputDevice: string, winPath: string): Promise<[ChildProcess, number, () => number]> {
    return new Promise((res, rej) => {
      const cp = spawn(this.ffmpegPath, [
        '-hide_banner',
        '-nostats',
        '-loglevel',
        'error',
        '-progress',
        'pipe:1',
        '-f',
        'dshow',
        '-i',
        `audio=${inputDevice}`,
        '-y',
        winPath,
      ]);

      let settled = false;
      let stderr = '';
      let progress = '';
      let capturedUs = 0;
      const capturedMs = () => capturedUs / 1000;
      const fail = (reason: string) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        cp.kill();
        rej(reason);
      };

      const timer = setTimeout(() => fail('timed out waiting for audio'), START_TIMEOUT_MS);

      // Progress output must always be consumed, or ffmpeg blocks once the pipe fills.
      // It reports captured time about twice a second and once more when ffmpeg quits.
      cp.stdout.on('data', (data: Buffer) => {
        progress += data.toString();
        const lines = progress.split('\n');
        progress = lines.pop();
        lines.forEach((line) => {
          const match = line.match(/^out_time_us=(\d+)/);
          if (match) {
            capturedUs = Math.max(capturedUs, parseInt(match[1]));
          }
        });

        if (!settled && capturedUs > 0) {
          settled = true;
          clearTimeout(timer);
          res([cp, Date.now() - capturedMs(), capturedMs]);
        }
      });
      cp.stderr.on('data', (data: Buffer) => (stderr += data.toString()));
      cp.once('error', (err) => fail(err.message));
      cp.once('exit', (code) => fail(`exited with code ${code} ${stderr.trim()}`));
    });
  }

  async pause(): Promise<void> {
    throw new Error('WSL pauses by segments; pause() should not be called.');
  }

  async resume(): Promise<void> {
    throw new Error('WSL resumes by segments; resume() should not be called.');
  }

  /**
   * Killing the WSL side interop process also ends the Windows process.
   */
  kill(pid: number, cp: ChildProcess): void {
    if (cp) {
      cp.kill();
      return;
    }
    try {
      process.kill(pid);
    } catch (error) {
      console.warn(`kill ${pid}:`, error.message);
    }
  }

  play(filePath: string, timeMs: number): ChildProcess {
    return spawn(this.ffplayPath, [
      '-hide_banner',
      '-nodisp',
      '-stats',
      '-autoexit',
      '-loglevel',
      'error',
      '-ss',
      `${timeMs / 1000}`,
      wslpath(filePath, true),
    ]);
  }

  getDeviceParser(): IDeviceParser {
    return {
      cmd: this.ffmpegPath,
      args: ['-hide_banner', '-nostats', '-f', 'dshow', '-list_devices', 'true', '-i', 'dummy'],
      searchPrefix: (line: string) => line.search(/\[dshow/) > -1 && line.search(/Alternative\sname/) === -1,
      lineParser: (line: string) => {
        const match = line.match(/"(.*?)"\s*\((audio|video)\)/);
        if (match) {
          return { type: match[2], device: { name: match[1] } as Device };
        }
        return undefined;
      },
    };
  }
}
