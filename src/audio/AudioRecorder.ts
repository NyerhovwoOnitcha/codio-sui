import { ChildProcess, execFile } from 'child_process';
import { renameSync, rmSync, writeFileSync } from 'fs';
import { promisify } from 'util';
import { getDeviceList } from '../utils';
import Audio from './Audio';

/**
 * Possible audio process states.
 */
enum State {
  NONE,
  RECORDING,
  PAUSE,
}

/**
 * Handle recording of audio.
 */
export default class AudioRecorder extends Audio implements IMedia {
  private audioInputDevice: string;
  private state: State;
  private segments: string[] = [];
  private segmentStartedAt: number | undefined;
  private segmentCapturedMs: (() => number) | undefined;

  /**
   * True when pausing ends the current audio segment instead of suspending the audio process.
   */
  get pausesBySegments(): boolean {
    return !!this.iPlatform.pausesBySegments;
  }

  async setDevice(prompt: (items: string[]) => Promise<string | undefined>): Promise<boolean> {
    if (this.iPlatform) {
      const deviceList: DeviceList = await getDeviceList(this.iPlatform.getDeviceParser());
      console.log('deviceList', deviceList);
      const audioDevices: Device[] = deviceList.audioDevices;
      if (audioDevices.length > 1) {
        const deviceName = await prompt(audioDevices.map((device: Device) => device.name));
        if (deviceName) {
          this.audioInputDevice = deviceName;
        }
      } else if (audioDevices.length === 1) {
        this.audioInputDevice = audioDevices[0].name;
      }
      return this.audioInputDevice ? true : false;
    }
  }

  /**
   * Start recording audio.
   * @returns Epoch time in ms of the first captured sample when the platform reports it.
   */
  async start(): Promise<number | undefined> {
    this.segments = [];
    return this.startSegment();
  }

  /**
   * Start recording to the audio file, or to a new segment file when the platform pauses by segments.
   */
  private async startSegment(): Promise<number | undefined> {
    const filePath = this.iPlatform.pausesBySegments
      ? `${this.audioFilePath}.part${this.segments.length}.mp3`
      : this.audioFilePath;
    const [cp, pid, startedAt, capturedMs] = await this.iPlatform.record(this.audioInputDevice, filePath);
    this.currentAudioProcess = cp;
    this.pid = pid;
    this.segmentStartedAt = startedAt;
    this.segmentCapturedMs = capturedMs;
    this.segments.push(filePath);
    this.state = State.RECORDING;
    return startedAt;
  }

  /**
   * Pause when recording audio.
   * @returns Epoch time in ms when audio capture actually ended, when the platform reports it.
   */
  async pause(): Promise<number | undefined> {
    if (!this.state || this.state === State.PAUSE) {
      return;
    }

    if (this.iPlatform.pausesBySegments) {
      await this.quitProcess(this.currentAudioProcess);
      this.state = State.PAUSE;
      if (this.segmentStartedAt !== undefined && this.segmentCapturedMs) {
        return this.segmentStartedAt + this.segmentCapturedMs();
      }
      return;
    }

    await this.iPlatform.pause(this.pid);
    this.state = State.PAUSE;
  }

  /**
   * Resume audio recording process.
   * @returns Epoch time in ms of the first sample captured after resuming, when the platform reports it.
   */
  async resume(): Promise<number | undefined> {
    if (this.state !== State.PAUSE) {
      return;
    }

    if (this.iPlatform.pausesBySegments) {
      return this.startSegment();
    }

    await this.iPlatform.resume(this.pid);
    this.state = State.RECORDING;
  }

  /**
   * Stop audio process in regards to OS.
   */
  async stop(): Promise<void> {
    if (this.state !== State.PAUSE) {
      await this.quitProcess(this.currentAudioProcess);
    }

    // Joining copies audio without re-encoding, so stopping is quick. Volume levelling
    // happens in the background after the recording is saved.
    if (this.iPlatform.pausesBySegments) {
      await this.joinSegments();
    }

    this.clear();
  }

  /**
   * Join recorded segments into the audio file and remove them.
   */
  private async joinSegments(): Promise<void> {
    if (this.segments.length === 1) {
      renameSync(this.segments[0], this.audioFilePath);
      return;
    }

    const listPath = `${this.audioFilePath}.segments.txt`;
    writeFileSync(listPath, this.segments.map((path) => `file '${path.replace(/'/g, "'\\''")}'`).join('\n'));
    try {
      await promisify(execFile)('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        listPath,
        '-c',
        'copy',
        '-y',
        this.audioFilePath,
      ]);
    } finally {
      rmSync(listPath, { force: true });
    }
    this.segments.forEach((path) => rmSync(path, { force: true }));
  }

  /**
   * Quit given audio process cleanly and wait for it to exit.
   * @param cp Audio process to quit.
   */
  private async quitProcess(cp: ChildProcess): Promise<void> {
    // Kill if VS Code process exits before audio process
    const killFunc = () => {
      this.iPlatform.kill(this.pid, cp);
    };
    process.once('exit', killFunc);

    // Listen to child process events and handle accordingly when quitting
    const p = new Promise<string>((res, rej) => {
      cp.once('exit', (code, signal) => {
        console.log('Audio cp exit', code, signal);

        process.removeListener('exit', killFunc);

        if (this.processExitedCleanly(code, signal)) {
          res('');
        } else {
          killFunc();
          rej('stopAudioProcess processExitedCleanly Error');
        }
      });

      cp.once('error', (err) => {
        console.log('Audio cp error', err);

        process.removeListener('exit', killFunc);
        killFunc();
        rej(err.message);
      });
    });

    this.quitRecording(cp);
    await p;
  }

  /**
   * Quit recording on ffmpeg by sending 'q' to the process input.
   * Only valid if duration argument not given when executed.
   */
  private quitRecording(cp: ChildProcess) {
    cp.stdin.write('q');
  }

  /**
   * Check if process exited cleanly.
   * @param code Exit code; 0 for no issues.
   * @param signal Signal code; null for no issues.
   * @return True on clean exit, false otherwise.
   */
  private processExitedCleanly(code: number, signal: string) {
    if (code || signal) {
      return false;
    }
    return true;
  }

  /**
   * Clear process and reset state.
   */
  private clear(): void {
    this.currentAudioProcess = null;
    this.segments = [];
    this.segmentStartedAt = undefined;
    this.segmentCapturedMs = undefined;
    this.state = State.NONE;
  }
}
