import { UI, MESSAGES, showChooseAudioDevice, MODAL_MESSAGE_OBJS } from '../user_interface/messages';
import Recorder from '../recorder/Recorder';
import FSManager from '../filesystem/FSManager';
import { Uri } from 'vscode';

export default async function recordStart(
  fsManager: FSManager,
  recorder: Recorder,
  destUri: Uri,
  workspaceRoot: Uri,
  codioName: string,
): Promise<void> {
  if (recorder.isRecording) {
    await recorder.stopRecording();
    recorder.saveRecording();
  }

  const path = fsManager.createTempCodioFolder();
  await recorder.loadCodio(path, codioName, destUri, workspaceRoot);
  const isDeviceAvailable = await recorder.setRecordingDevice(showChooseAudioDevice);
  if (!isDeviceAvailable) {
    UI.showModalMessage(MODAL_MESSAGE_OBJS.noRecordingDeviceAvailable);
    return;
  }

  // Show the status bar right away; it says 'Starting recording…' until audio is really recording.
  UI.showRecorderStatusBar(recorder);
  try {
    await recorder.startRecording();
  } catch (e) {
    UI.hideRecorderStatusBar();
    UI.showMessage(`Recording failed to start: ${e}`);
    return;
  }
  recorder.process.then(() => UI.hideRecorderStatusBar());
  UI.showMessage(MESSAGES.startingToRecord);
}
