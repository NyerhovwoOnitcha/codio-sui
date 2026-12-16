import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

interface SnapshotEntry {
  path: string;
  /** Base64 file content, or null when the file did not exist before playback. */
  content: string | null;
}

interface SnapshotFile {
  takenAt: number;
  entries: SnapshotEntry[];
}

const SNAPSHOT_FILE = 'playback-snapshot.json';

/**
 * Playback replays a codio on the real workspace files, leaving them as they were
 * at the end of the recording. A snapshot keeps the files a codio touches as they
 * were before playback, so they can be put back afterwards. It is saved to disk
 * so files can still be restored if VS Code closes during playback.
 */
export default class WorkspaceSnapshot {
  private static folder: string;

  /**
   * Set the folder to keep the pending snapshot in, e.g. the extension's global storage.
   */
  static setStorageFolder(folder: string): void {
    WorkspaceSnapshot.folder = folder;
    mkdirSync(folder, { recursive: true });
  }

  private static get path(): string {
    return join(WorkspaceSnapshot.folder, SNAPSHOT_FILE);
  }

  /**
   * True when a snapshot is waiting to be restored.
   */
  static isPending(): boolean {
    return !!WorkspaceSnapshot.folder && existsSync(WorkspaceSnapshot.path);
  }

  /**
   * Paths in the pending snapshot.
   */
  static paths(): string[] {
    if (!WorkspaceSnapshot.isPending()) {
      return [];
    }
    const snapshot: SnapshotFile = JSON.parse(readFileSync(WorkspaceSnapshot.path).toString());
    return snapshot.entries.map((entry) => entry.path);
  }

  /**
   * Save the current content of given file paths. Folders are skipped.
   * @param paths Absolute file paths the codio touches.
   */
  static take(paths: string[]): void {
    const entries: SnapshotEntry[] = [];
    for (const path of new Set(paths)) {
      if (!existsSync(path)) {
        entries.push({ path, content: null });
      } else if (lstatSync(path).isFile()) {
        entries.push({ path, content: readFileSync(path).toString('base64') });
      }
    }

    const snapshot: SnapshotFile = { takenAt: Date.now(), entries };
    writeFileSync(WorkspaceSnapshot.path, JSON.stringify(snapshot));
  }

  /**
   * Put files back as they were when the snapshot was taken and remove the snapshot.
   * @returns Paths that were restored.
   */
  static restore(): string[] {
    if (!WorkspaceSnapshot.isPending()) {
      return [];
    }

    const snapshot: SnapshotFile = JSON.parse(readFileSync(WorkspaceSnapshot.path).toString());
    const restored: string[] = [];
    for (const { path, content } of snapshot.entries) {
      try {
        if (content === null) {
          if (existsSync(path) && lstatSync(path).isFile()) {
            rmSync(path);
            restored.push(path);
          }
          continue;
        }

        const original = Buffer.from(content, 'base64');
        if (existsSync(path) && lstatSync(path).isFile() && readFileSync(path).equals(original)) {
          continue;
        }
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, original);
        restored.push(path);
      } catch (e) {
        console.error(`Restoring ${path} failed`, e);
      }
    }

    WorkspaceSnapshot.discard();
    return restored;
  }

  /**
   * Remove the pending snapshot without restoring it.
   */
  static discard(): void {
    rmSync(WorkspaceSnapshot.path, { force: true });
  }
}
