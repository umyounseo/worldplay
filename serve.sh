#!/bin/sh
# WorldPlay 로컬 서버 실행: http://localhost:8000
cd "$(dirname "$0")"
echo "WorldPlay → http://localhost:8000  (종료: Ctrl+C)"
(sleep 1 && open "http://localhost:8000") &
exec ruby -run -e httpd . -p 8000 -b 127.0.0.1
