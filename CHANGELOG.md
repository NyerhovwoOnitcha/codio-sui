## [0.15.5]
- Put files back after playback: playback replays on the real workspace files, which were left as the recording ended, losing later edits. Files are restored when playback stops or finishes, and after an interrupted playback (with confirmation).

## [0.15.4]
- Support VS Code connected to WSL: record and play audio with the Windows ffmpeg.exe/ffplay.exe instead of WSLg's audio bridge (settings: `codio.wsl.useWindowsAudio`, `codio.wsl.windowsFFmpegPath`).
- Keep code in sync with audio across recording pauses and at playback start.
- Level recorded audio volume in the background after saving (setting: `codio.normalizeAudio`).
- Faster saving, visible recording status bar timer and guarded pause/resume/save clicks.
- Fix recording length showing 00:00:00 and "content of the file is newer" errors while seeking.

## [0.14.0]
- Adding debug recording and playing.

## [0.13.0]
- Adding grouping of text editors.

## [0.12.0]
- Adding splitting of text editors.

## [0.11.0]
- Adding code folding inside documents.

## [0.10.0]
- Adding better file event handling and resiliency.

## [0.9.0]
- Support Linux OSes.

## [0.8.0]
- Recordings can now be paused and resumed.

## [0.7.0]
- Recordings can now be canceled.

## [0.6.0]
- Player pauses on mouse/keyboard interaction.

## [0.5.0]
- Added recorder status bar progress and interaction for when recording a codio

## [0.4.0]
- Added status bar progress and interaction for currently playing codio
- Added `Stop Codio` command

## [0.3.0]
- Moved UI from editor title to codio view
- Updated icons
- Added theme paths for icons

## [0.2.0]
- Added subtitles support

## [0.1.14]
- Fixed flaky text insertion when typing fast
- Added ability to choose audio recording device when there are multiple options
- Support for custom cursor color

## [0.1.13]
- Added icons to each codio in the codio viewer, improved docs with gifs

## [0.1.12]
- Add save recording to control panel

## [0.1.11]
- Bug fixes, improved icons and controls

## [0.1.10]
- Bug fix

## [0.1.9]
- Bug fix

## [0.1.8]
- Playing a codio from a workspace will play that codio on the files of that workspace.

## [0.1.7]
- Fix bug where the `Play Codio` command did not display codios inside your project.

## [0.1.6]
- Added initial support for saving codios in a project, displaying codios from a project. This is a first step for
adding codio "tutorials" to a codebase.

## [0.1.5]
- Docs

## [0.1.4]
- Bug Fixes

## [0.1.2]
- Added Initial experimental Windows Support.

## [0.1.1]
- Change Icon, internal restructuring.

## [0.1.0]
- Initial release! 🚀
