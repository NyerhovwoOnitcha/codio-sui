import { ChildProcess, spawn } from 'child_process';
import Audio from './Audio';

/** Longest wait for ffplay to report playback before starting the other media anyway. */
const START_TIMEOUT_MS = 3000;

/**
 * Handle playing of audio.
 */
export default class AudioPlayer extends Audio implements IMedia {
  /**
   * Start audio file from given time with no visuals and exit when done.
   * @param timeMs Time in milliseconds to seek into audio file.
   * @param onStarted Called once with the audio position in ms when sound is actually playing,
   * or with the given time if ffplay never reports it.
   */
  start(timeMs: number, onStarted?: (positionMs: number) => void): void {
    const cp = this.iPlatform.play
      ? this.iPlatform.play(this.audioFilePath, timeMs)
      : spawn('ffplay', [
          '-hide_banner',
          '-nodisp',
          '-stats',
          '-autoexit',
          '-loglevel',
          'error',
          '-ss',
          `${timeMs / 1000}`,
          `${this.audioFilePath}`,
        ]);
    this.currentAudioProcess = cp;
    this.pid = cp.pid;
    this.watchStart(cp, timeMs, onStarted);
  }

  /**
   * Watch ffplay status lines (e.g. '10.02 M-A: ...', the first number being the audio clock)
   * to find when sound is actually playing. Status output must always be consumed.
   */
  private watchStart(cp: ChildProcess, timeMs: number, onStarted?: (positionMs: number) => void): void {
    let started = false;
    let buffer = '';
    const done = (positionMs: number) => {
      if (!started) {
        started = true;
        clearTimeout(timer);
        onStarted?.(positionMs);
      }
    };
    const timer = setTimeout(() => done(timeMs), START_TIMEOUT_MS);

    cp.stderr?.on('data', (data: Buffer) => {
      if (started) {
        return;
      }
      buffer += data.toString();
      const lines = buffer.split(/[\r\n]/);
      buffer = lines.pop();
      for (const line of lines) {
        const match = line.match(/^\s*(\d+(?:\.\d+)?)\s+M-A:/);
        if (match) {
          done(parseFloat(match[1]) * 1000);
          return;
        }
      }
    });
    cp.once('exit', () => done(timeMs));
    cp.once('error', () => done(timeMs));
  }

  stop(): void {
    this.iPlatform.kill(this.pid, this.currentAudioProcess);
    this.currentAudioProcess = null;
  }
}
