#!/usr/bin/env python3
"""维护本地构建版本号：<官方版本>[.local.<x>.<y>]。

规则：
- 基线（官方产品版本）变化时，本地主版本 x 重置为 1、构建序号 y 从 0 开始。
- 同一基线内每次打包 y 自增；需要标记本地不兼容改动时手工把 x 加一。
- 预发布基线：``0.2.2-alpha.2`` -> ``0.2.2-alpha.2.local.1.0``
  稳定基线：``0.2.3`` -> ``0.2.3-test.local.1.0``（打包校验要求先出现 ``test`` 字段）
用法：
  local-version.py show            # 打印当前状态
  local-version.py next <base>     # 计算下一个版本（不写状态）
  local-version.py commit <base>   # 计算并写回状态
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

STATE = Path('~/Documents/AI_Projects/dsh-plugins/desktop-install/local-version.json').expanduser()
DEFAULT_MAJOR = 1


def read_state() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text())
    return {}


def write_state(state: dict) -> None:
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2) + '\n')


def has_prerelease(base: str) -> bool:
    return '-' in base


def compose(base: str, major: int, build: int) -> str:
    local = f'local.{major}.{build}'
    if has_prerelease(base):
        return f'{base}.{local}'
    return f'{base}-test.{local}'


def next_version(base: str) -> tuple[str, dict]:
    state = read_state()
    if state.get('base') != base:
        major, build = DEFAULT_MAJOR, 0
    else:
        major = int(state.get('major', DEFAULT_MAJOR))
        build = int(state.get('build', 0)) + 1
    return compose(base, major, build), {'base': base, 'major': major, 'build': build}


def main() -> int:
    action = sys.argv[1] if len(sys.argv) > 1 else 'show'
    if action == 'show':
        state = read_state()
        if not state:
            print('尚未记录本地版本；首次构建会从 .local.1.0 开始')
        else:
            print(json.dumps(state, ensure_ascii=False))
            print('当前版本：' + compose(state['base'], int(state['major']), int(state['build'])))
        return 0
    if action in {'next', 'commit'}:
        if len(sys.argv) < 3:
            print('usage: local-version.py next|commit <base-version>', file=sys.stderr)
            return 2
        version, state = next_version(sys.argv[2])
        if action == 'commit':
            write_state(state)
        print(version)
        return 0
    print('usage: local-version.py [show|next|commit] <base-version>', file=sys.stderr)
    return 2


if __name__ == '__main__':
    raise SystemExit(main())
