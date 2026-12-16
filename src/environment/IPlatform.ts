import { ChildProcess } from 'child_process';
import IDeviceParser from './IDeviceParser';

export default interface IPlatform {
  /**
   * True when pause/resume is done by stopping and starting a new audio segment
   * instead of suspending the process. Segments are joined when recording stops.
   */
  readonly pausesBySegments?: boolean;

  /**
   * Check if dependencies need to be installed.
   * @returns Resolve to true if all dependencies are available.
   */
  resolveDependencies(): Promise<boolean>;

  /**
   * Record using dependencies according to OS type.
   * @param inputDevice Input device identifier to use.
   * @param filePath File path to save at.
   * @returns Child process, its PID and optionally the epoch time in ms of the first captured sample
   * and a function returning how many ms of audio have been captured so far.
   */
  record(inputDevice: string, filePath: string): Promise<[ChildProcess, number, number?, (() => number)?]>;

  /**
   * Optionally play given audio file from given time; ffplay is spawned directly when not implemented.
   * @param filePath Audio file to play.
   * @param timeMs Time in milliseconds to start from.
   */
  play?(filePath: string, timeMs: number): ChildProcess;

  /**
   * Pause given process ID according to OS type.
   * @param pid Process ID to pause.
   */
  pause(pid: number): Promise<void>;

  /**
   * Resume given process ID according to OS type.
   * @param pid Process ID to resume.
   */
  resume(pid: number): Promise<void>;

  /**
   * Kill audio process according to OS type.
   * @param pid Process ID to stop.
   * @param cp Child process to try to quit.
   */
  kill(pid: number, cp: ChildProcess): void;

  /**
   * Returns a device parser to be used to find input (audio and video) devices according to OS type.
   */
  getDeviceParser(): IDeviceParser;
}
