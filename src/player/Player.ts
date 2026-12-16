import EditorPlayer from '../editor/EditorPlayer';
import ProgressTimer from '../ProgressTimer';
import FSManager from '../filesystem/FSManager';
import {
  commands,
  Disposable,
  TextEditorSelectionChangeEvent,
  TextEditorSelectionChangeKind,
  window,
  workspace,
} from 'vscode';
import AudioPlayer from '../audio/AudioPlayer';
import SubtitlesPlayer from '../subtitles/SubtitlesPlayer';
import Environment from '../environment/Environment';
import DebugPlayer from '../debug/DebugPlayer';
import { CODIO_FORMAT_VERSION } from '../recorder/Recorder';
import { MESSAGES, MODAL_MESSAGE_OBJS, UI } from '../user_interface/messages';
import WorkspaceSnapshot from './WorkspaceSnapshot';

const IS_PLAYING = 'isPlaying';
const IS_PAUSED = 'isPlayerPaused';

export default class Player {
  isPaused = false;
  isPlaying = false;
  codioPath: string;
  codioName: string;
  stateObservers: Array<(isPlaying: boolean, isPaused: boolean) => void>;

  totalMs: number;
  codioStartTimeMs: number;
  elapsedTimeMs = 0;
  private playId = 0;
  private mediaStarted = false;

  editorPlayer: EditorPlayer;
  debugPlayer: DebugPlayer;
  audioPlayer: AudioPlayer;
  subtitlesPlayer: SubtitlesPlayer;
  timer: ProgressTimer;

  closeCodioResolver: (value?: unknown) => void;
  process: Promise<unknown>;
  onPauseHandler: Disposable;

  /**
   * Create all media needed for the codio.
   * @param codioPath Path where codio was unzipped to access files.
   * @param workspaceToPlayOn Path of the current workspace.
   */
  async loadCodio(codioPath: string, workspaceToPlayOn: string): Promise<void> {
    console.log('loadCodio codioPath', codioPath);
    console.log('loadCodio workspaceToPlayOn', workspaceToPlayOn);

    this.setInitialState();
    this.codioPath = codioPath;
    const metadata = FSManager.getMetadata(codioPath);
    if (metadata.version !== CODIO_FORMAT_VERSION) {
      UI.showModalMessage(MODAL_MESSAGE_OBJS.Incompatible);
      throw Error(`Verison Mismatch: ${metadata.version} !== ${CODIO_FORMAT_VERSION}`);
    }

    console.log('loadCodio metaData', metadata);
    this.codioName = metadata.name;
    this.totalMs = metadata.length;

    this.editorPlayer = new EditorPlayer(workspaceToPlayOn);
    this.editorPlayer.import(FSManager.editorPath(codioPath));

    // Keep the files this codio changes as they are now, to put them back after playback.
    await restoreWorkspace();
    WorkspaceSnapshot.take(this.editorPlayer.touchedPaths());

    this.debugPlayer = new DebugPlayer();
    this.debugPlayer.import(FSManager.debugPath(this.codioPath));

    this.audioPlayer = new AudioPlayer(FSManager.audioPath(this.codioPath), Environment.getInstance());

    this.subtitlesPlayer = new SubtitlesPlayer();
    this.subtitlesPlayer.import(FSManager.subtitlesPath(this.codioPath));

    this.timer = new ProgressTimer(this.totalMs);
    this.timer.onFinish(() => {
      this.stop();
      FSManager.update();
    });

    this.process = new Promise((resolve) => (this.closeCodioResolver = resolve));
  }

  private setInitialState(): void {
    this.elapsedTimeMs = 0;
    this.codioStartTimeMs = undefined;
    this.totalMs = undefined;
    this.closeCodioResolver = undefined;
    this.process = undefined;
    this.stateObservers = [];
  }

  /**
   * Update given context to given value and update observers.
   * @param context String representing context to update.
   * @param value Value to set given context string to.
   */
  private updateContext(context: string, value: unknown): void {
    commands.executeCommand('setContext', context, value);
    this.stateObservers.forEach((obs) => {
      obs(this.isPlaying, this.isPaused);
    });
  }

  /**
   * Play media from given time in seconds.
   * @param timeMs Time in milliseconds to start playing media from.
   */
  play(timeMs: number): void {
    if (this.isPlaying) {
      this.pauseMedia();
    }

    this.isPaused = false;
    this.updateContext(IS_PAUSED, this.isPaused);

    console.log('play', timeMs);

    this.isPlaying = true;
    this.updateContext(IS_PLAYING, this.isPlaying);

    // Start audio first and start everything else from where the audio actually is
    // once it is heard, so start up delay doesn't put the code ahead of the voice.
    const playId = ++this.playId;
    this.elapsedTimeMs = timeMs;
    this.mediaStarted = false;
    this.audioPlayer.start(timeMs, (audioMs) => {
      if (playId !== this.playId) {
        return; // Paused, stopped or restarted while audio was starting.
      }

      const positionMs = Math.min(Math.max(audioMs, timeMs), this.totalMs ?? Infinity);
      this.elapsedTimeMs = positionMs;
      this.codioStartTimeMs = Date.now(); // The editor adjusts events' time.
      this.mediaStarted = true;
      this.editorPlayer.start(positionMs);
      this.debugPlayer.start(positionMs);
      this.subtitlesPlayer.start(positionMs);
      this.timer.start(positionMs);

      this.listenToInteractions();
    });
  }

  /**
   * Listen to mouse or keyboard interactions.
   */
  private listenToInteractions(): void {
    this.onPauseHandler = window.onDidChangeTextEditorSelection((e: TextEditorSelectionChangeEvent) => {
      if (e.kind && e.kind !== TextEditorSelectionChangeKind.Command) {
        this.onPauseHandler.dispose();
        this.pause();
        UI.showMessage(MESSAGES.interactive);
      }
    });
  }

  /**
   * Stop the currently playing codio.
   */
  async stop(): Promise<void> {
    this.isPlaying = false;
    this.updateContext(IS_PLAYING, this.isPlaying);
    this.closeCodio();
    // Let an event being processed finish before putting files back.
    await new Promise((res) => setTimeout(res, 300));
    const restored = await restoreWorkspace();
    if (restored.length) {
      UI.showMessage(`Codio put back ${restored.length} file(s) to how they were before playback.`);
    }
  }

  /**
   * Pause all media types: Editor, Audio, Subtitles, and Timer.
   */
  /**
   * Current playback position; it doesn't advance while audio is still starting.
   * @returns Position in milliseconds.
   */
  private currentPositionMs(): number {
    return this.mediaStarted ? this.elapsedTimeMs + (Date.now() - this.codioStartTimeMs) : this.elapsedTimeMs;
  }

  private pauseMedia(): void {
    this.playId++;
    this.mediaStarted = false;
    this.editorPlayer.stop();
    this.debugPlayer.stop();
    this.audioPlayer.stop();
    this.subtitlesPlayer.stop();
    this.timer.stop();
    this.onPauseHandler?.dispose();
  }

  /**
   * Pause media, update relative active time, and update state.
   */
  pause(): void {
    // How long has the codio been playing? Read before media stops.
    this.elapsedTimeMs = this.currentPositionMs();
    this.pauseMedia();
    this.isPaused = true;
    this.updateContext(IS_PAUSED, this.isPaused);
  }

  /**
   * Stop all media.
   */
  private closeCodio(): void {
    this.playId++;
    this.timer.stop();
    this.editorPlayer.stop();
    this.debugPlayer.stop();
    this.audioPlayer.stop();
    this.subtitlesPlayer.stop();
    this.closeCodioResolver();
    this.onPauseHandler?.dispose();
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
  onStateUpdate(observer: (isPlaying: boolean, isPaused: boolean) => void): void {
    this.stateObservers.push(observer);
  }

  /**
   * Rewind codio that is playing.
   * @param timeSecs Time in seconds.
   */
  rewind(timeSecs: number): void {
    // Get relative time since play started if not paused.
    if (!this.isPaused) {
      this.elapsedTimeMs = this.currentPositionMs();
    }

    // Get time from when/if the codio was paused.
    let timeToRewind = this.elapsedTimeMs - timeSecs * 1000;
    if (timeToRewind < 0) {
      timeToRewind = 0;
    }
    this.goto(timeToRewind);
  }

  /**
   * Forward codio that is playing.
   * @param timeSecs Time in seconds.
   */
  forward(timeSecs: number): void {
    // Get relative time since play started if not paused.
    if (!this.isPaused) {
      this.elapsedTimeMs = this.currentPositionMs();
    }

    // Get time from when/if the codio was paused.
    let timeToForward = this.elapsedTimeMs + timeSecs * 1000;
    if (timeToForward > this.totalMs) {
      timeToForward = this.totalMs;
    }
    this.goto(timeToForward);
  }

  /**
   * Move current loaded codio to given time.
   * @param relativeTimeMs Time in milliseconds.
   */
  goto(relativeTimeMs: number): void {
    console.log('goto', relativeTimeMs);
    this.elapsedTimeMs = relativeTimeMs;
    if (this.isPaused) {
      this.timer.goto(relativeTimeMs);
      this.editorPlayer.goto(relativeTimeMs);
      this.subtitlesPlayer.goto(relativeTimeMs);
      console.log('Player.goto done');
      return;
    }

    this.play(this.elapsedTimeMs);
  }
}

/**
 * Put files changed by playback back to how they were before it started.
 * Open editors with unsaved playback changes are reverted first so they reload cleanly.
 * @returns Paths that were restored.
 */
export async function restoreWorkspace(): Promise<string[]> {
  if (!WorkspaceSnapshot.isPending()) {
    return [];
  }

  const paths = new Set(WorkspaceSnapshot.paths());
  for (const td of workspace.textDocuments) {
    if (td.isDirty && td.uri.scheme === 'file' && paths.has(td.uri.fsPath)) {
      await window.showTextDocument(td.uri, { preview: false });
      await commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    }
  }

  return WorkspaceSnapshot.restore();
}
