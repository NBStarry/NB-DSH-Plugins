#!/bin/bash
# 只报告，不修改。检查本机是否存在重复的 DSH 桌面应用包（同一个 bundle id）。
set -u
root=$(cd "$(dirname "$0")/.." && pwd -P)
id='com.deepseek.harness'
fail=0

list_bundles() {
  local dir="$1" depth="$2"
  [ -d "$dir" ] || return 0
  /usr/bin/find "$dir" -maxdepth "$depth" -name 'DeepSeek Harness*.app' -type d -not -path '*/node_modules/*' 2>/dev/null
}

echo '=== /Applications 中的 DSH 应用包'
apps=()
while IFS= read -r p; do
  [ -n "$p" ] || continue
  bid=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$p/Contents/Info.plist" 2>/dev/null)
  [ "$bid" = "$id" ] || continue
  ver=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$p/Contents/Info.plist" 2>/dev/null)
  apps+=("$p")
  case "$ver" in
    *.local.*) local_note='本地构建' ;;
    *) local_note='非本地构建（缺 .local.x.y）'; fail=1 ;;
  esac
  echo "  $p  version=$ver  $local_note"
done < <(list_bundles /Applications 1)
if [ "${#apps[@]}" -eq 0 ]; then
  echo '  (none)'; fail=1
elif [ "${#apps[@]}" -gt 1 ]; then
  echo "  => 重复：/Applications 有 ${#apps[@]} 个应用包，应只保留一个"; fail=1
fi

echo '=== 已安装应用的更新源（必须不存在）'
feed_found=0
for p in ${apps[@]+"${apps[@]}"}; do
  if [ -e "$p/Contents/Resources/app-update.yml" ]; then
    echo "  => $p 含 app-update.yml：这是官方发行版，会被自动更新"; feed_found=1; fail=1
  fi
done
[ "$feed_found" -eq 0 ] && echo '  (none：更新器关闭，只跑本机构建)'

echo '=== 其他被禁止位置的 DSH 应用包'
stray=0
for dir in "$HOME/Applications" "$root"; do
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    bid=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$p/Contents/Info.plist" 2>/dev/null)
    [ "$bid" = "$id" ] || continue
    case "$p" in
      "$root"/worktrees/*/.desktop-build/*|"$root"/*/.desktop-build/*) continue ;;
    esac
    echo "  $p"; stray=$((stray+1))
  done < <(list_bundles "$dir" 4)
done
[ "$stray" -eq 0 ] && echo '  (none)' || fail=1

echo '=== 构建目录中的未打包应用（允许，但应在打包后删除）'
while IFS= read -r p; do
  [ -n "$p" ] || continue
  echo "  $p"
done < <(list_bundles "$root" 12 | grep -E '/\.desktop-build/' || true)

exit "$fail"
