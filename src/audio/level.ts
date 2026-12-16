import { execFile } from 'child_process';
import { renameSync, rmSync } from 'fs';
import { promisify } from 'util';

const run = promisify(execFile);

/** Spoken word loudness target in LUFS. */
const TARGET_LUFS = -16;
/** Below this the recording is treated as silence and left alone. */
const SILENCE_LUFS = -70;

/**
 * Level the loudness of given MP3 file in place so quiet microphones are clearly heard.
 * Measures integrated loudness once, then applies a fixed gain with a peak limiter,
 * which is several times faster than ffmpeg's loudnorm filter.
 * @param path MP3 file to level.
 * @returns True if the file was changed.
 */
export async function levelAudio(path: string): Promise<boolean> {
  const { stderr } = await run(
    'ffmpeg',
    ['-hide_banner', '-nostats', '-i', path, '-af', 'ebur128', '-f', 'null', '-'],
    {
      maxBuffer: 256 * 1024 * 1024,
    },
  );

  // The summary at the end holds the integrated loudness; per-frame lines come before it.
  const matches = [...stderr.matchAll(/^\s+I:\s+(-?\d+(?:\.\d+)?) LUFS/gm)];
  if (!matches.length) {
    throw new Error('Could not measure loudness.');
  }
  const loudness = parseFloat(matches[matches.length - 1][1]);
  const gainDb = Math.min(30, Math.max(-10, TARGET_LUFS - loudness));
  if (loudness <= SILENCE_LUFS || Math.abs(gainDb) < 1) {
    return false;
  }

  const outPath = `${path}.leveled.mp3`;
  try {
    await run('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      path,
      '-af',
      `highpass=f=80,volume=${gainDb.toFixed(1)}dB,alimiter=limit=0.84:level=false`,
      '-c:a',
      'libmp3lame',
      '-q:a',
      '4',
      '-y',
      outPath,
    ]);
    renameSync(outPath, path);
    return true;
  } finally {
    rmSync(outPath, { force: true });
  }
}
