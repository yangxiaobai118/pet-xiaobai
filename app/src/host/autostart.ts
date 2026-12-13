/**
 * 独立模式的开机自启：默认关闭，只有显式打开才写系统启动项。
 *
 * 三个平台各一条最小实现，都把「我们写了什么」放在一个固定名字下，关掉时只删自己那一条：
 * - Windows：`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的 `pet-xiaobai` 值（`reg.exe`）；
 * - Linux：`~/.config/autostart/pet-xiaobai.desktop`；
 * - macOS：`~/Library/LaunchAgents/com.pet-xiaobai.standalone.plist`（下次登录生效，不主动 load）。
 *
 * 不改桌面 helper 那份自启（它归 Electron 侧 `runtime/electron-helper/main/autostart.js`）；
 * 本模块只管独立模式入口。平台命令可注入，测试不碰真实启动项。
 * @module pet-xiaobai/src/host/autostart
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** 启动项在系统里的名字（Windows 值名 / Linux 与 macOS 的文件名主干）。 */
export const AUTOSTART_NAME = 'pet-xiaobai';

/** 当前自启状态。 */
export interface AutostartState {
  /** 本平台能不能做（拿不到入口路径时也算不能）。 */
  readonly supported: boolean;
  /** 启动项现在是否是我们写的。 */
  readonly enabled: boolean;
  /** 启用后会执行的命令（给界面展示原文）。 */
  readonly command: string;
  /** 启动项落点（Windows 值名 / 文件路径），排障用。 */
  readonly target: string;
  /** 不支持或读不到时的说明。 */
  readonly message?: string;
}

/** 构造依赖：全部可注入，测试不碰真实系统。 */
export interface AutostartDeps {
  /** 平台；缺省 `process.platform`。 */
  readonly platform?: NodeJS.Platform;
  /** 用户主目录；缺省 `USERPROFILE` / `HOME`。 */
  readonly home?: string;
  /** 要拉起的可执行文件；缺省 `process.execPath`。 */
  readonly execPath?: string;
  /** 入口脚本（独立模式的 `lib/standalone.js`）；缺省从 `process.argv[1]` 推。 */
  readonly entry?: string;
  /** 执行平台命令（Windows 的 reg）；测试注入。 */
  readonly run?: (file: string, args: readonly string[]) => string;
}

/** 自启服务。 */
export interface AutostartService {
  /** 读当前状态（不改任何东西）。 */
  state(): AutostartState;
  /** 打开自启（幂等）。 */
  enable(): AutostartState;
  /** 关掉自启（幂等；只删自己写的那条）。 */
  disable(): AutostartState;
}

/** Windows Run 键下的值名。 */
const WINDOWS_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';

/** 把可执行文件与入口拼成命令行（Windows 下带引号，路径可能有空格）。 */
function commandOf(execPath: string, entry: string): string {
  const quote = (value: string): string => '"' + value + '"';
  return entry === '' ? quote(execPath) : quote(execPath) + ' ' + quote(entry);
}

/**
 * 造一个自启服务。
 *
 * @param deps - 平台、主目录、可执行文件、入口与命令执行器（都可注入）。
 * @returns 读状态 / 打开 / 关闭三个动作。
 */
export function createAutostart(deps: AutostartDeps = {}): AutostartService {
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? process.env.USERPROFILE ?? process.env.HOME ?? '';
  const execPath = deps.execPath ?? process.execPath;
  const entry = deps.entry ?? process.argv[1] ?? '';
  const run =
    deps.run ??
    ((file: string, args: readonly string[]): string =>
      execFileSync(file, [...args], { encoding: 'utf8', windowsHide: true }));

  const command = commandOf(execPath, entry);
  const supported = execPath !== '';

  /** Linux / macOS 的启动项文件路径。 */
  const filePath = (): string => {
    if (platform === 'darwin')
      return join(home, 'Library', 'LaunchAgents', 'com.' + AUTOSTART_NAME + '.standalone.plist');
    return join(home, '.config', 'autostart', AUTOSTART_NAME + '.desktop');
  };

  /** 读 Windows 注册表里我们那个值；读不到返回 undefined（不抛）。 */
  const readWindowsValue = (): string | undefined => {
    try {
      const output = run('reg', ['query', WINDOWS_RUN_KEY, '/v', AUTOSTART_NAME]);
      const match = /REG_SZ\s+(.+)$/m.exec(output);
      return match?.[1]?.trim();
    } catch {
      // reg query 在「值不存在」时以非零退出：这是常态，不是错误。
      return undefined;
    }
  };

  /** 目标文件的文本内容（Linux 的 .desktop / macOS 的 plist）。 */
  const fileContent = (): string => {
    if (platform === 'darwin') {
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        '  <key>Label</key><string>com.' + AUTOSTART_NAME + '.standalone</string>',
        '  <key>ProgramArguments</key><array>',
        '    <string>' + execPath + '</string>',
        ...(entry === '' ? [] : ['    <string>' + entry + '</string>']),
        '  </array>',
        '  <key>RunAtLoad</key><true/>',
        '</dict></plist>',
        '',
      ].join('\n');
    }
    return [
      '[Desktop Entry]',
      'Type=Application',
      'Name=pet-xiaobai',
      'Comment=独立模式桌宠',
      'Exec=' + command,
      'X-GNOME-Autostart-enabled=true',
      '',
    ].join('\n');
  };

  return {
    state(): AutostartState {
      if (!supported) {
        return {
          supported: false,
          enabled: false,
          command,
          target: '',
          message: '拿不到可执行文件路径，无法设置开机自启。',
        };
      }
      if (platform === 'win32') {
        const value = readWindowsValue();
        return {
          supported: true,
          enabled: value !== undefined,
          command,
          target: WINDOWS_RUN_KEY + '\\' + AUTOSTART_NAME,
        };
      }
      const target = filePath();
      return { supported: true, enabled: existsSync(target), command, target };
    },
    enable(): AutostartState {
      if (!supported) return this.state();
      if (platform === 'win32') {
        run('reg', ['add', WINDOWS_RUN_KEY, '/v', AUTOSTART_NAME, '/t', 'REG_SZ', '/d', command, '/f']);
        return this.state();
      }
      const target = filePath();
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, fileContent(), 'utf8');
      return this.state();
    },
    disable(): AutostartState {
      if (!supported) return this.state();
      if (platform === 'win32') {
        try {
          run('reg', ['delete', WINDOWS_RUN_KEY, '/v', AUTOSTART_NAME, '/f']);
        } catch {
          // 值本来就不存在：关掉的目标已经达成，不当作错误。
        }
        return this.state();
      }
      const target = filePath();
      try {
        if (readFileSync(target, 'utf8').includes(AUTOSTART_NAME)) rmSync(target, { force: true });
      } catch {
        // 文件不存在 → 已经关着。
      }
      return this.state();
    },
  };
}
