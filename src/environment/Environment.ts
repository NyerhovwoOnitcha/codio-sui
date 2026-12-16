import { type as os_type } from 'os';
import Darwin from './Darwin';
import IPlatform from './IPlatform';
import Linux from './Linux';
import Windows_NT from './Windows_NT';
import Wsl, { findWindowsFFmpeg, isWsl } from './Wsl';
import { workspace } from 'vscode';

/*
platform = 'aix'
    | 'android'
    | 'darwin'
    | 'freebsd'
    | 'linux'
    | 'openbsd'
    | 'sunos'
    | 'win32'
    | 'cygwin'
    | 'netbsd';

arch = 'arm', 'arm64', 'ia32', 'mips', 'mipsel', 'ppc', 'ppc64', 's390', 's390x', 'x32', and 'x64'.

type =
  Darwin,
  Linux,
  Windows_NT
*/

const supported = {
  Darwin,
  Linux,
  Windows_NT,
};

export default class Environment {
  private static instance: IPlatform;
  private constructor() {
    // Intentionally left blank.
  }

  /**
   * Find OS type and create associated class for it.
   * @returns An instance of an IPlatform interface.
   */
  public static getInstance(): IPlatform {
    if (!Environment.instance) {
      const className = os_type();
      console.log('className', className);
      const wsl = Environment.createWsl(className);
      if (wsl) {
        Environment.instance = wsl;
      } else if (supported[className]) {
        Environment.instance = <IPlatform>new supported[className]();
      }
    }

    return Environment.instance;
  }

  /**
   * In WSL use the Windows ffmpeg for audio unless disabled or not found.
   * @param className OS type.
   * @returns WSL platform or undefined to fall back to the OS type platform.
   */
  private static createWsl(className: string): IPlatform | undefined {
    const config = workspace.getConfiguration('codio');
    if (className !== 'Linux' || !isWsl() || !config.get<boolean>('wsl.useWindowsAudio', true)) {
      return undefined;
    }

    const ffmpegPath = findWindowsFFmpeg(config.get<string>('wsl.windowsFFmpegPath'));
    if (!ffmpegPath) {
      console.warn('WSL detected but Windows ffmpeg.exe not found; using Linux audio.');
      return undefined;
    }

    console.log('Using Windows audio through WSL interop', ffmpegPath);
    return new Wsl(ffmpegPath);
  }
}
