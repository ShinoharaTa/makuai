# OAuth 編(#57)。suite.sh から source される(check / d1_json / create_event / slots_of / BASE / ALICE などを使う)。
# E2E_ONLY=oauth で、この編だけを回せる。

echo "=== OAuth 編 ==="

echo "== O1. CSRF: form POST の Origin 検査(hooks.server.ts)"
CEID=$(create_event 'E2E CSRF' 2027-05-01 2027-05-01 2027-05-02)
read -r -a CS <<< "$(slots_of "$CEID")"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/e/$CEID?/answer" \
  -H "Cookie: $BOB" -H "$ACCEPT" --data-urlencode "slot_${CS[0]}=yes")
check "Origin なしの form POST は 403" "403" "$CODE"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/e/$CEID?/answer" \
  -H "Cookie: $BOB" -H "Origin: https://evil.example" -H "$ACCEPT" --data-urlencode "slot_${CS[0]}=yes")
check "別オリジンの form POST は 403" "403" "$CODE"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/e/$CEID?/answer" \
  -H "Cookie: $BOB" -H "Origin: https://evil.example" -H "$ACCEPT" -H 'Content-Type: text/plain' --data "x")
check "別オリジンの text/plain POST も 403" "403" "$CODE"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/e/$CEID?/answer" \
  -H "Cookie: $BOB" -H "Origin: https://evil.example" -H "$ACCEPT" -F "slot_${CS[0]}=yes")
check "別オリジンの multipart POST も 403" "403" "$CODE"
CNT=$(d1_json "SELECT COUNT(*) c FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.event_id='$CEID'" "r[0].c")
check "拒否された POST は回答を保存しない" "0" "$CNT"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/e/$CEID?/answer" \
  -H "Cookie: $BOB" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "slot_${CS[0]}=yes")
check "同一オリジンの form POST は今までどおり 200" "200" "$CODE"
CNT=$(d1_json "SELECT COUNT(*) c FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.event_id='$CEID'" "r[0].c")
check "同一オリジンの回答は保存される" "1" "$CNT"
