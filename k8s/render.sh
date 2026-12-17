#!/bin/sh
# Hanya membuat manifest di stdout. Tidak menghubungi cluster atau mengubah file.
set -eu
export LC_ALL=C
if [ "$#" -ne 2 ]; then
  echo 'Gunakan sh k8s/render.sh DOMAIN IMAGE_DENGAN_TAG' >&2
  exit 2
fi
domain=$1
image=$2
case "$domain" in
  ''|*[!a-z0-9.-]*|.*|*.|*..*|-*|*-|*.-*|*-.*|example.com|*.example.com)
    echo 'Masukkan nama domain asli dalam huruf kecil tanpa https, port, atau path.' >&2
    exit 2 ;;
esac
if ! printf '%s\n' "$domain" | awk -F. 'NF < 2 || length > 253 {exit 1} {for(i=1;i<=NF;i++) if(length($i)>63) exit 1}'; then
  echo 'Periksa panjang dan format domain.' >&2
  exit 2
fi
case "$image" in
  ''|*[!a-zA-Z0-9.:_/@-]*|*//*|registry.example.com/*|*:latest)
    echo 'Pakai nama image beserta tag versi atau digest dari registry Anda.' >&2
    exit 2 ;;
esac
if ! printf '%s\n' "$image" | grep -Eq '^[a-z0-9][a-z0-9._:-]*(/[a-z0-9][a-z0-9._-]*)+(:[[:alnum:]_][[:alnum:]_.-]{0,127}|@sha256:[a-f0-9]{64})$'; then
  echo 'Contoh format image yang benar adalah registry.domain.id/tim/live07:v1.' >&2
  exit 2
fi
source_dir=$(CDPATH= cd "$(dirname "$0")" && pwd)
sed -e "s|^          image: .*|          image: $image|" \
    -e "s|^        - ciomy\\.example\\.com$|        - $domain|" \
    -e "s|^    - host: ciomy\\.example\\.com$|    - host: $domain|" \
    -e '/^# Ganti image /d' \
    "$source_dir/ciomy-k8s-traefik.yaml"
