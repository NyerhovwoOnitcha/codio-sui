import EditorRecorder from '../editor/EditorRecorder';
import ProgressTimer from '../ProgressTimer';
import FSManager from '../filesystem/FSManager';
import { Uri, commands, window, workspace } from 'vscode';
import { renameSync } from 'fs';
import { levelAudio } from '../audio/level';
import { compress } from '../filesystem/zlib_utils';
import AudioRecorder from '../audio/AudioRecorder';
import Environment from '../environment/Environment';
import DebugRecorder from '../debug/DebugRecorder';

export const CODIO_FORMAT_VERSION = '0.2.0';
const IS_RECORDING = 'isRecording';
const IS_PAUSED = 'isRecordingPaused';

/**
 * Manage media to record, cancel, stop, and save recordings.
 */
export default class Recorder {
  audioRecorder: AudioRecorder;
  editorRecorder: EditorRecorder;
  debugRecorder: DebugRecorder;
  timer: ProgressTimer;
  codioPath: string;
  destinationUri: Uri | null;
  workspaceUri: Uri | null;
  codioName: string;

  recordingStartTime: number;
  recordingLength = 0;
  isRecording = false;

  pauseStartTime: number;
  isPaused = false;
  /** Set while audio is starting, pausing or resuming, which can take a second or two. */
  transition: '' | 'Starting' | 'Pausing' | 'Resuming' | 'Stopping' = '';

  stateObservers: Array<(isRecording: boolean, isPaused: boolean) => void>;
  recordingSavedObservers: Array<() => void> = [];
  process: Promise<unknown>;
  stopRecordingResolver: (value?: unknown) => void;

  async loadCodio(codioPath: string, codioName: string, destinationUri: Uri, workspaceUri: Uri): Promise<void> {
    console.log('loadCodio', { codioPath, codioName, destinationUri, workspaceUri });
    this.timer = new ProgressTimer(0);
    this.audioRecorder = new AudioRecorder(FSManager.audioPath(codioPath), Environment.getInstance());
    this.editorRecorder = new EditorRecorder(workspaceUri.path);
    this.debugRecorder = new DebugRecorder();
    this.setInitialState(codioPath, codioName, destinationUri, workspaceUri);
  }

  private setInitialState(
    codioPath = '',
    codioName = '',
    destinationUri: Uri | null = null,
    workspaceUri: Uri | null = null,
  ) {
    this.codioPath = codioPath;
    this.codioName = codioName;
    this.destinationUri = destinationUri;
    this.workspaceUri = workspaceUri;
    this.process = undefined;
    this.stateObservers = [];
    this.recordingSavedObservers = [];
    this.pauseStartTime = 0;
    this.timer.setInitialState();
  }

  /**
   * Add observer to be notified on timer update.
   * @param observer Observer to add to timer onUpdate array.
   */
  onTimerUpdate(observer: (currentSecond: number, totalSeconds: number) => void): void {
    this.timer.onUpdate(observer);
  }

  /**
   * Add observer to be notified when state updates.
   * @param observer Observer to add to state update array.
   */
  onStateUpdate(observer: (isRecording: boolean, isPaused: boolean) => void): void {
    this.stateObservers.push(observer);
  }

  /**
   * Add observer to be notified when recording is saved.
   * @param observer Observer to add to recording saved array.
   */
  onRecordingSaved(observer: () => void): void {
    this.recordingSavedObservers.push(observer);
  }

  async setRecordingDevice(prompt: (items: string[]) => Promise<string | undefined>): Promise<boolean> {
    return this.audioRecorder.setDevice(prompt);
  }

  /**
   * Start recording on all media and set state.
   */
  async startRecording(): Promise<void> {
    const estimatedStartTime = Date.now() + 300;

    this.setTransition('Starting');
    let audioStartTime: number | undefined;
    try {
      audioStartTime = await this.audioRecorder.start();
    } finally {
      this.setTransition('');
    }
    // Start the visible timer once audio is really being recorded.
    this.timer.start(0);
    // Use when audio actually started capturing if the platform reports it.
    this.recordingStartTime = audioStartTime ?? estimatedStartTime;
    await this.editorRecorder.start(this.recordingStartTime);
    this.debugRecorder.start(this.recordingStartTime);
    this.process = new Promise((resolve) => (this.stopRecordingResolver = resolve));

    this.isRecording = true;
    this.updateContext(IS_RECORDING, this.isRecording);
  }

  /**
   * Set the current transition and update observers so the UI can show it.
   * @param transition Transition in progress or empty when done.
   */
  private setTransition(transition: Recorder['transition']): void {
    this.transition = transition;
    this.stateObservers.forEach((obs) => obs(this.isRecording, this.isPaused));
  }

  /**
   * Update given context to given value and update observers.
   * @param context String representing context to update.
   * @param value Value to set given context string to.
   */
  private updateContext(context: string, value: unknown): void {
    commands.executeCommand('setContext', context, value);
    this.stateObservers.forEach((obs) => {
      obs(this.isRecording, this.isPaused);
    });
  }

  /**
   * Cancel recording and reset state.
   */
  async cancel(): Promise<void> {
    await this.stopRecording();
    this.setInitialState();
  }

  /**
   * Stop recording and set state.
   */
  async stopRecording(): Promise<void> {
    // Segment based audio can stop while paused; suspended audio processes must be resumed to quit.
    if (this.isPaused && !this.audioRecorder.pausesBySegments) {
      await this.resumeMedia();
    }

    const stoppedAt = this.isPaused ? this.pauseStartTime : Date.now();
    this.timer.stop();
    this.setTransition('Stopping');
    try {
      this.debugRecorder.stop();
      this.editorRecorder.stop();
      await this.audioRecorder.stop();
    } finally {
      this.setTransition('');
    }

    // Pauses are already removed by moving the start time forward on resume.
    this.recordingLength = Math.max(0, Math.round(stoppedAt - this.recordingStartTime));
    this.stopRecordingResolver();

    this.isPaused = false;
    this.updateContext(IS_PAUSED, this.isPaused);

    this.isRecording = false;
    this.updateContext(IS_RECORDING, this.isRecording);
  }

  /**
   * Pause Codio media.
   */
  async pause(): Promise<void> {
    if (this.transition || this.isPaused) {
      return; // Already pausing/resuming; ignore repeated clicks.
    }
    this.setTransition('Pausing');
    try {
      await this.pauseMedia();
    } finally {
      this.setTransition('');
    }
  }

  private async pauseMedia(): Promise<void> {
    const requestedAt = Date.now();
    this.timer.stop();
    this.debugRecorder.stop();
    this.editorRecorder.stop();
    const audioPausedAt = await this.audioRecorder.pause();
    // Pause starts when audio capture actually ended, if the platform reports it.
    this.pauseStartTime = audioPausedAt ?? requestedAt;

    this.isPaused = true;
    this.updateContext(IS_PAUSED, this.isPaused);
  }

  /**
   * Resume Codio media.
   */
  async resume(): Promise<void> {
    if (this.transition || !this.isPaused) {
      return; // Already pausing/resuming; ignore repeated clicks.
    }
    this.setTransition('Resuming');
    try {
      await this.resumeMedia();
    } finally {
      this.setTransition('');
    }
  }

  private async resumeMedia(): Promise<void> {
    const audioResumedAt = (await this.audioRecorder.resume()) ?? Date.now();
    this.timer.start(this.timer.currentSecond * 1000);

    // Remove the pause from the timeline: move the start time and earlier events forward
    // by the gap in the audio, so events after the pause line up with the joined audio.
    if (this.pauseStartTime) {
      const pauseMs = Math.max(0, audioResumedAt - this.pauseStartTime);
      this.recordingStartTime += pauseMs;
      this.editorRecorder.shiftEvents(pauseMs);
      this.debugRecorder.shiftEvents(pauseMs);
      this.pauseStartTime = 0;
    }

    this.editorRecorder.start(this.recordingStartTime);
    this.debugRecorder.start(this.recordingStartTime);

    this.isPaused = false;
    this.updateContext(IS_PAUSED, this.isPaused);
  }

  /**
   * Level the audio volume of a saved recording and replace the saved file.
   * Runs after saving so the save itself is quick; until it finishes the
   * recording plays with its original volume.
   * @param codioPath Folder holding the recording's files.
   * @param destinationUri Saved codio file to replace.
   */
  private static async levelSavedAudio(codioPath: string, destinationUri: Uri): Promise<void> {
    try {
      if (await levelAudio(FSManager.audioPath(codioPath))) {
        const tmpPath = `${destinationUri.fsPath}.tmp`;
        compress(codioPath, tmpPath);
        renameSync(tmpPath, destinationUri.fsPath);
      }
    } catch (e) {
      console.warn('Levelling audio volume failed; recording keeps its original volume.', e);
    }
  }

  /**
   * Save recording by getting codio content and constructing objects to save to file.
   * Alert any observers.
   */
  async saveRecording(): Promise<void> {
    try {
      const debugContent = this.debugRecorder.export();
      const editorContent = this.editorRecorder.export();
      const metaDataJsonContent = { length: this.recordingLength, name: this.codioName, version: CODIO_FORMAT_VERSION };
      const metaDataContent = JSON.stringify(metaDataJsonContent);

      const codioPath = this.codioPath;
      const destinationUri = this.destinationUri;
      await FSManager.saveRecordingToFile(debugContent, editorContent, metaDataContent, codioPath, destinationUri);
      this.recordingSavedObservers.forEach((obs) => obs());

      if (workspace.getConfiguration('codio').get<boolean>('normalizeAudio', true)) {
        const leveling = Recorder.levelSavedAudio(codioPath, destinationUri);
        window.setStatusBarMessage('$(loading~spin) Codio: levelling audio volume…', leveling);
      }
    } catch (e) {
      console.error('Saving recording failed', e);
    }
  }
}
