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

# --- OAuth 用の小道具 ---
jget() { # jget <json> <node 式(j が JSON)>
  node -e 'let j;try{j=JSON.parse(process.argv[1])}catch{j=null};const v=eval(process.argv[2]);console.log(v===undefined?"undefined":typeof v==="object"?JSON.stringify(v):v)' "$1" "$2"
}
clear_register_log() {
  npx wrangler d1 execute makuai --local --command "DELETE FROM oauth_register_log" > /dev/null
}
register() { # register <JSON 本文> [curl の追加引数...] -> 1 行目: HTTP コード, 2 行目以降: 本文
  local body="$1"; shift
  curl -s -w '\n%{http_code}' -X POST "$BASE/api/auth/oauth2/register" \
    -H 'Content-Type: application/json' "$@" --data-binary "$body" \
    | { local out; out=$(cat); echo "${out##*$'\n'}"; echo "${out%$'\n'*}"; }
}
LOOPBACK_REG='{"client_name":"E2E Client","redirect_uris":["http://127.0.0.1/callback"],"token_endpoint_auth_method":"none","grant_types":["authorization_code","refresh_token"],"response_types":["code"]}'
new_client() { # new_client -> client_id(戻り先 http://127.0.0.1/callback の公開クライアント)
  jget "$(register "$LOOPBACK_REG" | tail -n +2)" 'j.client_id'
}
pkce() { # pkce -> "<verifier> <challenge>"
  node -e 'const c=require("crypto");const v=c.randomBytes(32).toString("base64url");console.log(v,c.createHash("sha256").update(v).digest("base64url"))'
}
REDIRECT="http://127.0.0.1:3118/callback"
authorize() { # authorize <client_id> <challenge> [curl の追加引数...] -> "<HTTP コード> <リダイレクト先>"(AUTH_SCOPE で scope を変える)
  local cid="$1" ch="$2"; shift 2
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -G "$BASE/api/auth/oauth2/authorize" "$@" \
    --data-urlencode response_type=code --data-urlencode "client_id=$cid" --data-urlencode "redirect_uri=${AUTH_REDIRECT:-$REDIRECT}" \
    --data-urlencode "scope=${AUTH_SCOPE:-offline_access events:read}" --data-urlencode state=st1 --data-urlencode "code_challenge=$ch" \
    --data-urlencode code_challenge_method=S256 --data-urlencode "resource=$BASE/mcp"
}
consent() { # consent <同意画面へのリダイレクト先> -> 同意 API の応答 JSON
  local q="${1#*\?}"
  curl -s -X POST "$BASE/api/auth/oauth2/consent" -H "Cookie: $ALICE" -H "$ORIGIN" -H 'Content-Type: application/json' \
    --data-binary "$(node -e 'console.log(JSON.stringify({accept:true,oauth_query:process.argv[1]}))' "$q")"
}
exchange() { # exchange <client_id> <code> <verifier> -> トークン応答 JSON(Origin なしの form POST)
  curl -s -X POST "$BASE/api/auth/oauth2/token" -H 'Content-Type: application/x-www-form-urlencoded' \
    --data-urlencode grant_type=authorization_code --data-urlencode "code=$2" --data-urlencode "client_id=$1" \
    --data-urlencode "redirect_uri=$REDIRECT" --data-urlencode "code_verifier=$3" --data-urlencode "resource=$BASE/mcp"
}
refresh() { # refresh <client_id> <refresh_token> -> トークン応答 JSON
  curl -s -X POST "$BASE/api/auth/oauth2/token" -H 'Content-Type: application/x-www-form-urlencoded' \
    --data-urlencode grant_type=refresh_token --data-urlencode "refresh_token=$2" --data-urlencode "client_id=$1" \
    --data-urlencode "resource=$BASE/mcp"
}
connect() { # connect <client_id> -> トークン応答 JSON(認可 → 同意 → 交換)
  local v c loc code
  read -r v c <<< "$(pkce)"
  loc=$(authorize "$1" "$c" -H "Cookie: $ALICE" | cut -d' ' -f2)
  code=$(jget "$(consent "$loc")" 'new URL(j.url).searchParams.get("code")')
  exchange "$1" "$code" "$v"
}
has() { # has <文字列> <本文> -> yes / no
  case "$2" in *"$1"*) echo yes ;; *) echo no ;; esac
}
mcp_status() { # mcp_status <access_token> -> /mcp の HTTP コード
  curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H "Authorization: Bearer $1" \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
}

echo "== O2. メタデータ(/.well-known)"
PRM=$(curl -s "$BASE/.well-known/oauth-protected-resource/mcp")
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/.well-known/oauth-protected-resource/mcp")
check "保護対象のメタデータが 200" "200" "$CODE"
check "resource が <BASE>/mcp" "$BASE/mcp" "$(jget "$PRM" 'j.resource')"
check "authorization_servers[0] が <BASE>/api/auth" "$BASE/api/auth" "$(jget "$PRM" 'j.authorization_servers[0]')"
check "scopes_supported に events:read" "true" "$(jget "$PRM" 'j.scopes_supported.includes("events:read")')"
ASM=$(curl -s "$BASE/.well-known/oauth-authorization-server/api/auth")
CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/.well-known/oauth-authorization-server/api/auth")
check "認可サーバのメタデータが 200" "200" "$CODE"
check "registration_endpoint" "$BASE/api/auth/oauth2/register" "$(jget "$ASM" 'j.registration_endpoint')"
check "code_challenge_methods_supported に S256" "true" "$(jget "$ASM" 'j.code_challenge_methods_supported.includes("S256")')"
check "scopes_supported に offline_access" "true" "$(jget "$ASM" 'j.scopes_supported.includes("offline_access")')"
check "token_endpoint_auth_methods_supported に none" "true" "$(jget "$ASM" 'j.token_endpoint_auth_methods_supported.includes("none")')"
check "client_id_metadata_document_supported が無いか false" "false" "$(jget "$ASM" '!!j.client_id_metadata_document_supported')"

echo "== O3. 動的クライアント登録"
clear_register_log
OUT=$(register '{"client_name":"E2E‮ Reg","redirect_uris":["http://127.0.0.1/callback"],"token_endpoint_auth_method":"none","logo_uri":"https://example.com/l.png","client_uri":"https://example.com","jwks_uri":"https://example.com/jwks","scope":"openid email"}')
check "Cookie なし・application_type なしの登録は 201" "201" "$(echo "$OUT" | head -1)"
CID=$(jget "$(echo "$OUT" | tail -n +2)" 'j.client_id')
check "client_id が返る" "yes" "$([ -n "$CID" ] && [ "$CID" != undefined ] && echo yes || echo no)"
ROW=$(d1_json "SELECT user_id, icon, uri, jwks_uri, scopes, name, application_type FROM oauth_client WHERE client_id='$CID'" 'JSON.stringify(r[0])')
check "user_id / icon / uri / jwks_uri が NULL" "null,null,null,null" "$(jget "$ROW" '[j.user_id,j.icon,j.uri,j.jwks_uri].map(String).join(",")')"
check "scopes が offline_access と events:read と answers:write" '["offline_access","events:read","answers:write"]' "$(jget "$ROW" 'JSON.parse(j.scopes)')"
check "名前の双方向制御文字は除かれる" "E2E Reg" "$(jget "$ROW" 'j.name')"
check "ループバックの戻り先は native と見なされる" "native" "$(jget "$ROW" 'j.application_type')"
OUT=$(register "$LOOPBACK_REG" -H "Cookie: $ALICE")
CID2=$(jget "$(echo "$OUT" | tail -n +2)" 'j.client_id')
check "ログイン済み Cookie つきでも登録は 201" "201" "$(echo "$OUT" | head -1)"
check "ログイン済みで登録しても user_id は NULL" "null" "$(d1_json "SELECT user_id u FROM oauth_client WHERE client_id='$CID2'" 'String(r[0].u)')"
OUT=$(register '{"redirect_uris":["http://example.com/cb"]}')
check "http の非ループバックの戻り先は 400 invalid_redirect_uri" "400:invalid_redirect_uri" "$(echo "$OUT" | head -1):$(jget "$(echo "$OUT" | tail -n +2)" 'j.error')"

echo "== O3b. Cookie で叩けるクライアント登録・変更の API は閉じている"
BEFORE=$(d1_json "SELECT COUNT(*) c FROM oauth_client" 'r[0].c')
for P in create-client update-client delete-client client/rotate-secret client/rotate-keys; do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/oauth2/$P" -H "Cookie: $ALICE" -H "$ORIGIN" \
    -H 'Content-Type: application/json' --data-binary "{\"client_id\":\"$CID\",\"redirect_uris\":[\"https://example.com/cb\"],\"client_name\":\"x\",\"grant_types\":[\"client_credentials\"],\"update\":{\"client_name\":\"y\"}}")
  check "Cookie つき POST /oauth2/$P は 404" "404" "$CODE"
done
check "閉じた API で oauth_client の行は増えない" "$BEFORE" "$(d1_json "SELECT COUNT(*) c FROM oauth_client" 'r[0].c')"
check "閉じた API で既存クライアントは消えない・変わらない" "1:E2E Reg" "$(d1_json "SELECT COUNT(*) || ':' || MAX(name) n FROM oauth_client WHERE client_id='$CID'" 'r[0].n')"

echo "== O4. 本文の大きさ"
BEFORE=$(d1_json "SELECT (SELECT COUNT(*) FROM oauth_client) || ':' || (SELECT COUNT(*) FROM oauth_register_log) n" 'r[0].n')
BIG=$(node -e 'const base={redirect_uris:["http://127.0.0.1/callback"],client_name:"x",pad:""};const s=JSON.stringify(base);base.pad="a".repeat(4097-s.length);console.log(JSON.stringify(base))')
check "(4,097 バイトの本文を作れている)" "4097" "$(printf %s "$BIG" | wc -c | tr -d ' ')"
OUT=$(register "$BIG")
check "4,097 バイトの本文は 400" "400" "$(echo "$OUT" | head -1)"
OUT=$(register "$BIG" -H 'Transfer-Encoding: chunked')
check "Content-Length なし(chunked)の 4,097 バイトの本文も 400" "400" "$(echo "$OUT" | head -1)"
AFTER=$(d1_json "SELECT (SELECT COUNT(*) FROM oauth_client) || ':' || (SELECT COUNT(*) FROM oauth_register_log) n" 'r[0].n')
check "oauth_client と oauth_register_log の行数が変わらない" "$BEFORE" "$AFTER"

echo "== O5. 登録のレート制限"
clear_register_log
OKS=0
for i in $(seq 1 10); do
  [ "$(register "$LOOPBACK_REG" | head -1)" = "201" ] && OKS=$((OKS+1))
done
check "同じ IP から 10 回登録できる" "10" "$OKS"
check "ip_hash に IP の平文が無い(16 進 32 文字)" "0" "$(d1_json "SELECT COUNT(*) c FROM oauth_register_log WHERE ip_hash LIKE '%127.0.0.1%' OR ip_hash LIKE '%::1%' OR length(ip_hash) <> 32" 'r[0].c')"
BEFORE=$(d1_json "SELECT COUNT(*) c FROM oauth_register_log" 'r[0].c')
HDR=$(curl -s -D - -o /dev/null -X POST "$BASE/api/auth/oauth2/register" -H 'Content-Type: application/json' --data-binary "$LOOPBACK_REG")
check "11 回目は 429" "429" "$(echo "$HDR" | head -1 | cut -d' ' -f2)"
check "429 に Retry-After: 3600" "3600" "$(echo "$HDR" | grep -i '^retry-after:' | cut -d' ' -f2 | tr -d '\r')"
check "429 の前後で oauth_register_log の行数が同じ" "$BEFORE" "$(d1_json "SELECT COUNT(*) c FROM oauth_register_log" 'r[0].c')"
clear_register_log
# 同時に来た要求でも上限を超えて通らない(先に記録を書いてから数える)
PAR=$(mktemp -d)
for i in $(seq 1 20); do
  curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/oauth2/register" \
    -H 'Content-Type: application/json' --data-binary "$LOOPBACK_REG" > "$PAR/$i" &
done
wait
PAR_OK=$(cat "$PAR"/* | grep -o 201 | wc -l | tr -d ' ')
PAR_429=$(cat "$PAR"/* | grep -o 429 | wc -l | tr -d ' ')
rm -rf "$PAR"
check "20 並列の登録で 201 は 10 件以下" "yes" "$([ "$PAR_OK" -le 10 ] && echo yes || echo "no($PAR_OK)")"
check "20 並列の残りは 429" "20" "$((PAR_OK + PAR_429))"
check "並列のあと oauth_register_log は 201 の件数だけ" "$PAR_OK" "$(d1_json "SELECT COUNT(*) c FROM oauth_register_log" 'r[0].c')"
clear_register_log
# 検査は通るが Better Auth が 400 を返す本文でも 1 回に数える(拒否が書込なしで済むように)
BAD_REG='{"redirect_uris":["http://127.0.0.1/cb"],"application_type":"web","token_endpoint_auth_method":"none"}'
CODES=""
for i in $(seq 1 15); do CODES="$CODES $(register "$BAD_REG" | head -1)"; done
check "Better Auth が拒否する本文は 1〜10 回目が 400" "400 400 400 400 400 400 400 400 400 400" "$(echo $CODES | cut -d' ' -f1-10)"
check "11 回目以降は 429" "429 429 429 429 429" "$(echo $CODES | cut -d' ' -f11-15)"
check "記録は 10 行で頭打ち" "10" "$(d1_json "SELECT COUNT(*) c FROM oauth_register_log" 'r[0].c')"
clear_register_log
NOWMS=$(node -e 'console.log(Date.now())')
npx wrangler d1 execute makuai --local --command "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<200) INSERT INTO oauth_register_log (id, ip_hash, created_at) SELECT 'g' || i, printf('%032d', i), $NOWMS FROM n" > /dev/null
check "全体で 24 時間に 200 件あると登録は 429" "429" "$(register "$LOOPBACK_REG" | head -1)"
clear_register_log

echo "== O6. 登録だけでは何もできない"
CID=$(new_client)
read -r VER CH <<< "$(pkce)"
R=$(authorize "$CID" "$CH")
check "未ログインの認可要求は /login へ" "302 $BASE/login" "$(echo "$R" | sed 's/?.*//')"
check "未ログインではコードが出ない" "no" "$(echo "$R" | grep -q 'code=' && echo yes || echo no)"
R=$(authorize "$CID" "$CH" -H "Cookie: $ALICE")
check "ログイン済みでも同意前は同意画面へ(コードは出ない)" "302 $BASE/oauth/consent:no" "$(echo "$R" | sed 's/?.*//'):$(echo "$R" | grep -q '[?&]code=' && echo yes || echo no)"
TOK=$(exchange "$CID" "bogus-code" "$VER")
check "同意なしでトークンは得られない" "invalid_grant:undefined" "$(jget "$TOK" 'j.error+":"+j.access_token')"
TOK=$(curl -s -X POST "$BASE/api/auth/oauth2/token" -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode grant_type=client_credentials --data-urlencode "client_id=$CID" --data-urlencode "scope=events:read")
check "client_credentials でもトークンは得られない" "undefined" "$(jget "$TOK" 'j.access_token')"
R=$(AUTH_REDIRECT='https://evil.example/cb' authorize "$CID" "$CH" -H "Cookie: $ALICE")
check "登録外の戻り先へはリダイレクトしない" "no" "$(echo "$R" | cut -d' ' -f2 | grep -q '^https://evil.example' && echo yes || echo no)"
check "登録外の戻り先はエラー(コードが出ない)" "no" "$(echo "$R" | grep -q 'code=' && echo yes || echo no)"

echo "== O7. 認可 → 同意 → トークン交換"
CID=$(new_client)
read -r VER CH <<< "$(pkce)"
LOC=$(authorize "$CID" "$CH" -H "Cookie: $ALICE")
check "ログイン済みの認可要求は /oauth/consent へリダイレクト" "302 $BASE/oauth/consent" "$(echo "$LOC" | sed 's/?.*//')"
CON=$(consent "$(echo "$LOC" | cut -d' ' -f2)")
CB=$(jget "$CON" 'j.url')
check "同意 API が戻り先 + code を返す" "http://127.0.0.1:3118/callback:yes" "$(echo "$CB" | sed 's/?.*//'):$(echo "$CB" | grep -q '[?&]code=' && echo yes || echo no)"
CODE_=$(jget "$CON" 'new URL(j.url).searchParams.get("code")')
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/auth/oauth2/consent" -H "Cookie: $ALICE" \
  -H 'Content-Type: application/x-www-form-urlencoded' --data 'accept=true')
check "token / revoke 以外の /api/auth への Origin なし form POST は 403" "403" "$CODE"
TOK=$(exchange "$CID" "$CODE_" "$VER")
AT=$(jget "$TOK" 'j.access_token'); RT=$(jget "$TOK" 'j.refresh_token')
check "Origin なしの form POST でコードを交換できる(アクセストークンは JWT)" "3" "$(echo "$AT" | awk -F. '{print NF}')"
check "リフレッシュトークンが返る" "yes" "$([ -n "$RT" ] && [ "$RT" != undefined ] && echo yes || echo no)"
# コードの再利用は、そのコードから出たトークンを取り消す(Better Auth の挙動)ので、別の接続で確かめる
CIDX=$(new_client)
read -r VERX CHX <<< "$(pkce)"
CODEX=$(jget "$(consent "$(authorize "$CIDX" "$CHX" -H "Cookie: $ALICE" | cut -d' ' -f2)")" 'new URL(j.url).searchParams.get("code")')
RTX=$(jget "$(exchange "$CIDX" "$CODEX" "$VERX")" 'j.refresh_token')
check "同じコードの 2 回目は invalid_grant" "invalid_grant" "$(jget "$(exchange "$CIDX" "$CODEX" "$VERX")" 'j.error')"
check "再利用されたコードから出たリフレッシュトークンは使えなくなる" "invalid_grant" "$(jget "$(refresh "$CIDX" "$RTX")" 'j.error')"
check "返したリフレッシュトークンの平文が DB に無い" "0" "$(d1_json "SELECT COUNT(*) c FROM oauth_refresh_token WHERE token='$RT'" 'r[0].c')"

echo "== O8. /mcp の認証"
HDR=$(curl -s -D - -o /dev/null -X POST "$BASE/mcp" -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
check "トークンなしの /mcp は 401" "401" "$(echo "$HDR" | head -1 | cut -d' ' -f2)"
check "WWW-Authenticate に resource_metadata=" "yes" "$(echo "$HDR" | grep -i '^www-authenticate:' | grep -q 'resource_metadata=' && echo yes || echo no)"
CODE=$(mcp_status "$AT")
check "トークンつきの /mcp は 401 でも 403 でもない" "200" "$CODE"
check "GET /mcp は 405" "405" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/mcp" -H "Authorization: Bearer $AT")"
check "別オリジンの Origin つき /mcp は 403" "403" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Origin: https://evil.example' -H 'Content-Type: application/json' --data '{}')"
TAMPER=$(echo "$AT" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{s=s.trim();const i=s.length-5;console.log(s.slice(0,i)+(s[i]==="A"?"B":"A")+s.slice(i+1))})')
check "署名を 1 文字変えたトークンは 401" "401" "$(mcp_status "$TAMPER")"
KEY=$(d1_json "SELECT id, private_key FROM jwks ORDER BY created_at DESC LIMIT 1" 'JSON.stringify(r[0])')
KID=$(jget "$KEY" 'j.id'); PK=$(jget "$KEY" 'j.private_key')
CLAIMS=$(echo "$AT" | cut -d. -f2 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Buffer.from(s.trim(),"base64url").toString()))')
WRONG_AUD=$(node tests/e2e/sign-jwt.mjs "$SECRET" "$KID" "$PK" "$(jget "$CLAIMS" 'JSON.stringify({...j,aud:"'"$BASE"'/other"})')")
EXPIRED=$(node tests/e2e/sign-jwt.mjs "$SECRET" "$KID" "$PK" "$(jget "$CLAIMS" 'JSON.stringify({...j,iat:j.iat-7200,exp:j.iat-3600})')")
RESIGNED=$(node tests/e2e/sign-jwt.mjs "$SECRET" "$KID" "$PK" "$CLAIMS")
check "(同じ鍵で作り直したトークンは通る = 鍵の扱いが正しい)" "200" "$(mcp_status "$RESIGNED")"
check "別の aud のトークンは 401" "401" "$(mcp_status "$WRONG_AUD")"
check "期限切れのトークンは 401" "401" "$(mcp_status "$EXPIRED")"

echo "== O8b. MCP のツール(list_my_events / get_event)"
MCP_ACCEPT='Accept: application/json, text/event-stream'
mcp_call() { # mcp_call <access_token> <JSON 本文> -> 応答の本文
  curl -s -X POST "$BASE/mcp" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" --data-binary "$2"
}
tool_call() { # tool_call <access_token> <ツール名> <引数 JSON> -> 応答の本文
  mcp_call "$1" "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"$2\",\"arguments\":$3}}"
}
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"e2e","version":"0"}}}'
HDR=$(curl -s -D - -o /tmp/makuai-e2e-mcp.json -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" \
  -H 'Content-Type: application/json' -H "$MCP_ACCEPT" --data-binary "$INIT")
check "initialize は 200" "200" "$(echo "$HDR" | head -1 | cut -d' ' -f2)"
check "initialize の応答は JSON(SSE ではない)" "yes" "$(echo "$HDR" | grep -i '^content-type:' | grep -q 'application/json' && echo yes || echo no)"
check "initialize の serverInfo.name が makuai" "makuai:1" "$(jget "$(cat /tmp/makuai-e2e-mcp.json)" 'j.result.serverInfo.name+":"+j.id')"
check "notifications/initialized は 202" "202" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" \
  -H 'Content-Type: application/json' -H "$MCP_ACCEPT" --data '{"jsonrpc":"2.0","method":"notifications/initialized"}')"
check "ping は空の結果" "{}" "$(jget "$(mcp_call "$AT" '{"jsonrpc":"2.0","id":2,"method":"ping"}')" 'j.result')"
TOOLS=$(mcp_call "$AT" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
check "tools/list は 2 つ" "get_event,list_my_events" "$(jget "$TOOLS" 'j.result.tools.map(t=>t.name).sort().join(",")')"
check "ツールの説明に「利用者が書いたデータ」の注意がある" "true,true" "$(jget "$TOOLS" 'j.result.tools.map(t=>t.description.includes("利用者が書いたデータ")).join(",")')"
MODERN_META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"e2e","version":"0"},"io.modelcontextprotocol/clientCapabilities":{}}'
MTOOLS=$(curl -s -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: tools/list' \
  --data-binary "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/list\",\"params\":{$MODERN_META}}")
check "2026-07-28 版の形(initialize なし・ヘッダつき)でも tools/list が 2 つ" "get_event,list_my_events" "$(jget "$MTOOLS" 'j.result.tools.map(t=>t.name).sort().join(",")')"
MCALL=$(curl -s -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: tools/call' -H 'Mcp-Name: list_my_events' \
  --data-binary "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"list_my_events\",\"arguments\":{},$MODERN_META}}")
check "2026-07-28 版の形で list_my_events を呼べる" "Asia/Tokyo" "$(jget "$MCALL" 'j.result.structuredContent.timezone')"
check "tools.listChanged は false(一覧の変化を通知しない)" "false" "$(jget "$(cat /tmp/makuai-e2e-mcp.json)" 'j.result.capabilities.tools.listChanged')"
LHDR=$(curl -s -D - -o /tmp/makuai-e2e-listen.json --max-time 5 -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: subscriptions/listen' \
  --data-binary "{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"subscriptions/listen\",\"params\":{\"notifications\":{\"toolsListChanged\":true},$MODERN_META}}"; echo "curl=$?")
check "subscriptions/listen は SSE を開かずにすぐ終わる(JSON の -32601)" "0:yes:-32601" \
  "$(echo "$LHDR" | grep -o 'curl=[0-9]*' | cut -d= -f2):$(echo "$LHDR" | grep -i '^content-type:' | grep -q 'application/json' && echo yes || echo no):$(jget "$(cat /tmp/makuai-e2e-listen.json)" 'j.error.code')"
check "不正な JSON は -32700" "-32700" "$(jget "$(mcp_call "$AT" '{"jsonrpc":')" 'j.error.code')"

# fixture: アリスの調整(ボブ・キャロルが回答)/ アリスの過去に確定した調整 / ボブだけの調整(アリスは無関係)
MEV=$(create_event $'E2E MCP\n\u202e一覧\u200b' 2027-06-01 2027-06-01 2027-06-02)
read -r -a MS <<< "$(slots_of "$MEV")"
curl -s -o /dev/null -X POST "$BASE/e/$MEV?/answer" -H "Cookie: $BOB" -H "$ORIGIN" -H "$ACCEPT" \
  --data-urlencode "slot_${MS[0]}=yes" --data-urlencode "slot_${MS[1]}=maybe" --data-urlencode "slot_${MS[2]}=no"
curl -s -o /dev/null -X POST "$BASE/e/$MEV?/answer" -H "Cookie: $CAROL" -H "$ORIGIN" -H "$ACCEPT" \
  --data-urlencode "slot_${MS[0]}=yes" --data-urlencode "slot_${MS[1]}=no" --data-urlencode "display_name=キャロ"
curl -s -o /dev/null -X POST "$BASE/e/$MEV/manage?/updateInfo" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" \
  --data-urlencode $'title=E2E MCP\n\u202e一覧\u200b' --data-urlencode 'venue=会場' --data-urlencode 'memo=秘密のメモ'
PEV=$(create_event 'E2E MCP 過去' 2020-01-01 2020-01-01 2020-01-02)
curl -s -o /dev/null -X POST "$BASE/e/$PEV/manage?/confirm" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" \
  --data-urlencode "slot_id=$(slots_of "$PEV" | cut -d' ' -f1)"
BEV=$(curl -s -o /dev/null -w '%{redirect_url}' -X POST "$BASE/events/new?/create" -H "Cookie: $BOB" -H "$ORIGIN" -H "$ACCEPT" \
  --data-urlencode 'title=E2E MCP ボブだけ' --data-urlencode 'slot_date=2027-06-01' --data-urlencode 'slot_time=13:00' | sed 's|.*/e/||; s|?.*||')
check "(fixture を作れた)" "yes" "$([ -n "$MEV" ] && [ -n "$PEV" ] && [ -n "$BEV" ] && echo yes || echo no)"

LIST=$(tool_call "$AT" list_my_events '{}')
LROW="j.result.structuredContent.events.find(e=>e.event_id===\"$MEV\")"
check "list_my_events に fixture の調整が出る(主催・候補 3・回答 2)" "owner:3:2:open" \
  "$(jget "$LIST" "[$LROW.my_role,$LROW.slot_count,$LROW.participant_count,$LROW.status].join(\":\")")"
check "一覧のタイトルから改行・双方向制御・ゼロ幅文字が除かれる" "E2E MCP 一覧" "$(jget "$LIST" "$LROW.title")"
check "一覧の text は structuredContent と同じ内容" "true" "$(jget "$LIST" 'JSON.stringify(JSON.parse(j.result.content[0].text))===JSON.stringify(j.result.structuredContent)')"
check "一覧に timezone: Asia/Tokyo" "Asia/Tokyo" "$(jget "$LIST" 'j.result.structuredContent.timezone')"
check "既定では過去に確定した調整を含めない" "false" "$(jget "$LIST" "j.result.structuredContent.events.some(e=>e.event_id===\"$PEV\")")"
check "他人だけの調整は一覧に出ない" "false" "$(jget "$LIST" "j.result.structuredContent.events.some(e=>e.event_id===\"$BEV\")")"
check "一覧にメモ・参加者名が無い" "no:no:no" "$(has '秘密のメモ' "$LIST"):$(has 'ボブ' "$LIST"):$(has 'memo' "$LIST")"
LISTP=$(tool_call "$AT" list_my_events '{"include_past":true}')
check "include_past: true で過去に確定した調整も出る" "true" "$(jget "$LISTP" "j.result.structuredContent.events.some(e=>e.event_id===\"$PEV\"&&e.confirmed.date===\"2020-01-01\")")"

EV=$(tool_call "$AT" get_event "{\"event_id\":\"$MEV\"}")
WEB=$(curl -s "$BASE/e/$MEV" -H "Cookie: $ALICE")
WEB_COUNTS=$(echo "$WEB" | grep -o 'count-yes[^>]*>○[0-9]*\|count-maybe[^>]*>△[0-9]*' | sed 's/.*[○△]//' | paste -sd, -)
check "(Web の集計を読めた)" "2,0,0,1,0,0" "$WEB_COUNTS"
check "get_event の ○△ の人数が Web の集計と一致" "$WEB_COUNTS" "$(jget "$EV" 'j.result.structuredContent.slots.flatMap(s=>[s.counts.yes,s.counts.maybe]).join(",")')"
check "get_event の参加者数が Web と一致" "$(echo "$WEB" | grep -o 'class="person-name[ "]' | wc -l | tr -d ' ')" "$(jget "$EV" 'j.result.structuredContent.participants.length')"
check "参加者は表示名と回答だけ(表示名の上書きも反映)" "ボブ:yes,maybe,no|キャロ:yes,no" \
  "$(jget "$EV" "j.result.structuredContent.participants.map(p=>p.name+':'+[\"${MS[0]}\",\"${MS[1]}\",\"${MS[2]}\"].map(s=>p.answers[s]).filter(Boolean).join(',')).join('|')")"
check "参加者の項目は name と answers だけ" "answers,name" "$(jget "$EV" 'Object.keys(j.result.structuredContent.participants[0]).sort().join(",")')"
check "timezone・メモ・自分の回答(未回答は null)・役割" "Asia/Tokyo:秘密のメモ:null:owner" \
  "$(jget "$EV" '[j.result.structuredContent.timezone,j.result.structuredContent.memo,j.result.structuredContent.my_answers,j.result.structuredContent.my_role].map(String).join(":")')"
check "get_event のタイトルも整えてある" "E2E MCP 一覧" "$(jget "$EV" 'j.result.structuredContent.title')"
check "応答に @・内部 ID(u_)・アイコン URL が無い" "no:no:no" "$(has '@' "$LIST$EV"):$(has 'u_' "$LIST$EV"):$(has 'googleusercontent' "$LIST$EV")"
EVB=$(tool_call "$AT" get_event "{\"event_id\":\"$BEV\"}")
EVX=$(tool_call "$AT" get_event '{"event_id":"no_such_event"}')
check "他人の調整はツールのエラー" "true" "$(jget "$EVB" 'j.result.isError')"
check "他人の調整と存在しない ID は同じエラー" "$(jget "$EVX" 'JSON.stringify(j.result)')" "$(jget "$EVB" 'JSON.stringify(j.result)')"
check "存在しない ID でも HTTP は 200" "200" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" \
  -H 'Content-Type: application/json' -H "$MCP_ACCEPT" --data '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"get_event","arguments":{"event_id":"no_such_event"}}}')"
BEV2=$(curl -s -o /dev/null -w '%{redirect_url}' -X POST "$BASE/events/new?/create" -H "Cookie: $BOB" -H "$ORIGIN" -H "$ACCEPT" \
  --data-urlencode 'title=E2E MCP ボブ主催' --data-urlencode 'slot_date=2027-06-03' --data-urlencode 'slot_time=13:00' | sed 's|.*/e/||; s|?.*||')
curl -s -o /dev/null -X POST "$BASE/e/$BEV2?/answer" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "slot_$(slots_of "$BEV2")=maybe"
EV2=$(tool_call "$AT" get_event "{\"event_id\":\"$BEV2\"}")
check "回答した他人の調整は読める(役割 participant・自分の回答つき)" "participant:maybe" "$(jget "$EV2" 'j.result.structuredContent.my_role+":"+Object.values(j.result.structuredContent.my_answers).join()')"
check "回答した他人の調整は一覧にも出る" "participant" "$(jget "$(tool_call "$AT" list_my_events '{}')" "j.result.structuredContent.events.find(e=>e.event_id===\"$BEV2\").my_role")"
# グループ宛: アリスがメンバーのグループ(主催はボブ)と、アリスが入っていないグループ(キャロルだけ)
GSUF=$(node -e 'console.log(Date.now())')
npx wrangler d1 execute makuai --local --command "
INSERT INTO groups (id, name, owner_id, created_at, updated_at) VALUES ('g_mcp_in_$GSUF', 'E2E MCP 仲間', 'u_bob', $GSUF, $GSUF), ('g_mcp_out_$GSUF', 'E2E MCP よそ', 'u_carol', $GSUF, $GSUF);
INSERT INTO group_members (id, group_id, user_id, role, created_at) VALUES
 ('gm1_$GSUF', 'g_mcp_in_$GSUF', 'u_bob', 'admin', $GSUF), ('gm2_$GSUF', 'g_mcp_in_$GSUF', 'u_alice', 'member', $GSUF),
 ('gm3_$GSUF', 'g_mcp_out_$GSUF', 'u_carol', 'admin', $GSUF);
INSERT INTO events (id, owner_id, group_id, title, status, created_at, updated_at) VALUES
 ('ev_mcp_gin_$GSUF', 'u_bob', 'g_mcp_in_$GSUF', 'E2E MCP グループ宛', 'open', $GSUF, $GSUF),
 ('ev_mcp_gout_$GSUF', 'u_carol', 'g_mcp_out_$GSUF', 'E2E MCP よそのグループ宛', 'open', $GSUF, $GSUF);" > /dev/null
GLIST=$(tool_call "$AT" list_my_events '{}')
check "メンバーのグループ宛の調整は一覧に my_role: group で出る" "group" "$(jget "$GLIST" "(j.result.structuredContent.events.find(e=>e.event_id===\"ev_mcp_gin_$GSUF\")||{}).my_role")"
check "入っていないグループ宛の調整は一覧に出ない" "false" "$(jget "$GLIST" "j.result.structuredContent.events.some(e=>e.event_id===\"ev_mcp_gout_$GSUF\")")"
check "メンバーのグループ宛の調整は get_event で読める" "group:E2E MCP グループ宛" "$(jget "$(tool_call "$AT" get_event "{\"event_id\":\"ev_mcp_gin_$GSUF\"}")" 'j.result.structuredContent.my_role+":"+j.result.structuredContent.title')"
check "入っていないグループ宛の調整は存在しない ID と同じエラー" "$(jget "$EVX" 'JSON.stringify(j.result)')" "$(jget "$(tool_call "$AT" get_event "{\"event_id\":\"ev_mcp_gout_$GSUF\"}")" 'JSON.stringify(j.result)')"
# run.sh は groups を消さないので、ここで消す
npx wrangler d1 execute makuai --local --command "DELETE FROM events WHERE id IN ('ev_mcp_gin_$GSUF','ev_mcp_gout_$GSUF'); DELETE FROM groups WHERE id IN ('g_mcp_in_$GSUF','g_mcp_out_$GSUF');" > /dev/null
NOSCOPE=$(node tests/e2e/sign-jwt.mjs "$SECRET" "$KID" "$PK" "$(jget "$CLAIMS" 'JSON.stringify({...j,scope:"offline_access"})')")
check "events:read の無いトークンは 403" "403" "$(mcp_status "$NOSCOPE")"

echo "== O8c. MCP の書き込み(answer_event)"
WSCOPE="offline_access events:read answers:write"
audit_count() { # audit_count <where 句> -> mcp_audit の件数
  d1_json "SELECT COUNT(*) c FROM mcp_audit WHERE $1" 'r[0].c'
}
answer_call() { # answer_call <access_token> <引数 JSON> -> 応答の本文
  tool_call "$1" answer_event "$2"
}
npx wrangler d1 execute makuai --local --command "DELETE FROM mcp_audit" > /dev/null
check "mcp_audit の列は id・user_id・client_id・tool・event_id・outcome・created_at だけ(自由文なし)" \
  "client_id,created_at,event_id,id,outcome,tool,user_id" "$(d1_json "PRAGMA table_info(mcp_audit)" 'r.map(c=>c.name).sort().join(",")')"
WCID=$(new_client)
WTOK=$(AUTH_SCOPE="$WSCOPE" connect "$WCID")
WAT=$(jget "$WTOK" 'j.access_token')
check "(answers:write つきのトークンを得た)" "yes" "$(jget "$(echo "$WAT" | cut -d. -f2 | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(Buffer.from(s.trim(),"base64url").toString()))')" 'j.scope.split(" ").includes("answers:write")?"yes":"no"')"
WTOOLS=$(mcp_call "$WAT" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')
check "answers:write があれば tools/list に answer_event が出る" "answer_event,get_event,list_my_events" "$(jget "$WTOOLS" 'j.result.tools.map(t=>t.name).sort().join(",")')"
check "answer_event は読み取り専用ではない" "false" "$(jget "$WTOOLS" 'j.result.tools.find(t=>t.name==="answer_event").annotations.readOnlyHint')"
check "events:read だけのトークンの tools/list に answer_event は無い" "false" "$(jget "$(mcp_call "$AT" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')" 'j.result.tools.some(t=>t.name==="answer_event")')"

# アリス主催・未回答の調整
WEV=$(create_event 'E2E MCP 回答' 2027-07-01 2027-07-01 2027-07-02)
read -r -a WS <<< "$(slots_of "$WEV")"
marks3() { echo "[{\"slot_id\":\"${WS[0]}\",\"mark\":\"$1\"},{\"slot_id\":\"${WS[1]}\",\"mark\":\"$2\"},{\"slot_id\":\"${WS[2]}\",\"mark\":\"$3\"}]"; }
web_counts() { # Web の集計(○ と △ の人数を候補順に)
  curl -s "$BASE/e/$1" -H "Cookie: $BOB" | grep -o 'count-yes[^>]*>○[0-9]*\|count-maybe[^>]*>△[0-9]*' | sed 's/.*[○△]//' | paste -sd, -
}
my_rows() { # my_rows <event_id> -> "<participants の行数>:<answers の行数>"(アリス)
  d1_json "SELECT (SELECT COUNT(*) FROM participants WHERE event_id='$1' AND user_id='u_alice') || ':' || (SELECT COUNT(*) FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.event_id='$1' AND p.user_id='u_alice') n" 'r[0].n'
}
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":$(marks3 yes maybe no)}")
check "answer_event で ○△× を保存できる" "false:3" "$(jget "$R" 'String(!!j.result.isError)+":"+j.result.structuredContent.saved_slot_ids.length')"
check "結果の項目は event_id と 3 つの slot_id 一覧だけ" "cleared_slot_ids,event_id,ignored_slot_ids,saved_slot_ids" "$(jget "$R" 'Object.keys(j.result.structuredContent).sort().join(",")')"
check "保存した回答が Web の集計に出る" "1,0,0,1,0,0" "$(web_counts "$WEV")"
check "新しく参加した表示名は Web の既定(表示名なし = アカウントの名前)" "null" "$(d1_json "SELECT display_name d FROM participants WHERE event_id='$WEV' AND user_id='u_alice'" 'r[0].d')"
check "(参加者 1 行・回答 3 行)" "1:3" "$(my_rows "$WEV")"
answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":$(marks3 yes maybe no)}" > /dev/null
check "同じ内容でもう一度呼んでも行が増えない" "1:3" "$(my_rows "$WEV")"
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"display_name\":\"なりすまし\",\"marks\":[{\"slot_id\":\"${WS[1]}\",\"mark\":\"yes\",\"display_name\":\"なりすまし\"}]}")
check "display_name を付けても回答は保存される(余分な引数は無視)" "false" "$(jget "$R" 'String(!!j.result.isError)')"
check "display_name は保存されない" "null:no" "$(d1_json "SELECT display_name d FROM participants WHERE event_id='$WEV' AND user_id='u_alice'" 'r[0].d'):$(has 'なりすまし' "$(curl -s "$BASE/e/$WEV" -H "Cookie: $BOB")")"
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"no\"},{\"slot_id\":\"${MS[0]}\",\"mark\":\"yes\"}]}")
check "別の調整の slot_id を混ぜるとエラー" "true" "$(jget "$R" 'String(!!j.result.isError)')"
check "そのとき何も保存しない(1 つ目の候補は ○ のまま)" "yes" "$(d1_json "SELECT mark FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.user_id='u_alice' AND a.slot_id='${WS[0]}'" 'r[0].mark')"
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[2]}\",\"mark\":\"clear\"}]}")
check "clear で未回答に戻る" "${WS[2]}:1:2" "$(jget "$R" 'j.result.structuredContent.cleared_slot_ids.join()'):$(my_rows "$WEV")"
curl -s -o /dev/null -X POST "$BASE/e/$WEV/manage?/cancelSlot" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "slot_id=${WS[2]}"
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[2]}\",\"mark\":\"yes\"},{\"slot_id\":\"${WS[1]}\",\"mark\":\"no\"}]}")
check "中止の候補は保存せず ignored_slot_ids で返す" "${WS[2]}|${WS[1]}|1:2" "$(jget "$R" '[j.result.structuredContent.ignored_slot_ids.join(),j.result.structuredContent.saved_slot_ids.join()].join("|")')|$(my_rows "$WEV")"
R=$(answer_call "$WAT" "{\"event_id\":\"$BEV\",\"marks\":[{\"slot_id\":\"$(slots_of "$BEV")\",\"mark\":\"yes\"}]}")
check "読めない調整(他人だけの調整)には回答できない(get_event と同じエラー)" "$(jget "$EVB" 'JSON.stringify(j.result)')" "$(jget "$R" 'JSON.stringify(j.result)')"
check "(読めない調整には参加者が増えない)" "0" "$(d1_json "SELECT COUNT(*) c FROM participants WHERE event_id='$BEV' AND user_id='u_alice'" 'r[0].c')"
curl -s -o /dev/null -X POST "$BASE/e/$WEV/manage?/suspend" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data ""
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"maybe\"}]}")
SUSP_MSG='ただいま募集停止中です。候補の調整が終わるまで、回答は一時お休みです'
check "募集停止中は拒否(Web と同じ文言)" "true:$SUSP_MSG" "$(jget "$R" 'String(!!j.result.isError)+":"+j.result.content[0].text')"
check "(Web の ?/answer も同じ文言で 409)" "yes" "$(has "$SUSP_MSG" "$(curl -s -X POST "$BASE/e/$WEV?/answer" -H "Cookie: $BOB" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "slot_${WS[0]}=yes")")"
check "(停止中は回答が変わらない)" "yes" "$(d1_json "SELECT mark FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.user_id='u_alice' AND a.slot_id='${WS[0]}'" 'r[0].mark')"
curl -s -o /dev/null -X POST "$BASE/e/$WEV/manage?/reopen" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data ""

# スコープ不足: SDK に渡す前に HTTP 403 + insufficient_scope(ツールの結果にしない)
HDR=$(curl -s -D - -o /tmp/makuai-e2e-403.json -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" \
  --data-binary "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"answer_event\",\"arguments\":{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"no\"}]}}}" | tr -d '\r')
WWW=$(echo "$HDR" | grep -i '^www-authenticate:')
check "events:read だけのトークンで answer_event を呼ぶと HTTP 403" "403" "$(echo "$HDR" | head -1 | cut -d' ' -f2)"
check "WWW-Authenticate に insufficient_scope と scope=\"events:read answers:write\"" "yes:yes" \
  "$(has 'error="insufficient_scope"' "$WWW"):$(has 'scope="events:read answers:write"' "$WWW")"
check "403 の本文はツールの結果ではない" "undefined" "$(jget "$(cat /tmp/makuai-e2e-403.json)" 'j.result')"
check "(スコープ不足の呼び出しは保存しない)" "yes" "$(d1_json "SELECT mark FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.user_id='u_alice' AND a.slot_id='${WS[0]}'" 'r[0].mark')"
check "2026-07-28 版の形でも 403" "403" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: tools/call' -H 'Mcp-Name: answer_event' \
  --data-binary "{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"answer_event\",\"arguments\":{},$MODERN_META}}")"
check "トークンなしの 401 も scope=\"events:read answers:write\" を求める" "yes" \
  "$(has 'scope="events:read answers:write"' "$(curl -s -D - -o /dev/null -X POST "$BASE/mcp" -H 'Content-Type: application/json' --data '{}' | grep -i '^www-authenticate:')")"

# 監査: 成功と拒否が 1 行ずつ(自由文なし)
check "mcp_audit: 成功(ok)が記録される" "5" "$(audit_count "user_id='u_alice' AND outcome='ok' AND event_id='$WEV' AND client_id='$WCID' AND tool='answer_event'")"
check "mcp_audit: スコープ不足(denied_scope)が 1 行ずつ" "2" "$(audit_count "user_id='u_alice' AND outcome='denied_scope' AND event_id IS NULL AND client_id='$CID'")"
check "mcp_audit: 停止中(conflict)が 1 行" "1" "$(audit_count "outcome='conflict' AND event_id='$WEV'")"
check "mcp_audit: 無関係の slot_id(invalid)は調整 ID つき、読めない調整(invalid)は ID なし" "1:1" \
  "$(audit_count "outcome='invalid' AND event_id='$WEV'"):$(audit_count "outcome='invalid' AND event_id IS NULL")"
check "mcp_audit に読めない調整の ID は残らない" "0" "$(audit_count "event_id='$BEV'")"

# 90 日より古い行は、書くついでに消える
OLD90=$(node -e 'console.log(Date.now()-91*86400000)'); NEW89=$(node -e 'console.log(Date.now()-89*86400000)')
npx wrangler d1 execute makuai --local --command "INSERT INTO mcp_audit (id, user_id, client_id, tool, event_id, outcome, created_at) VALUES
 ('old_audit', 'u_bob', 'x', 'answer_event', NULL, 'ok', $OLD90), ('keep_audit', 'u_bob', 'x', 'answer_event', NULL, 'ok', $NEW89)" > /dev/null
answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"yes\"}]}" > /dev/null
check "91 日前の記録は消え、89 日前の記録は残る" "0:1" "$(audit_count "id='old_audit'"):$(audit_count "id='keep_audit'")"

# 設定画面に直近の書き込み
HTML=$(curl -s "$BASE/settings" -H "Cookie: $ALICE")
check "設定画面に書き込みの記録(直近 10 件)が出る" "yes:10" "$(has 'アプリからの書き込み' "$HTML"):$(echo "$HTML" | grep -o 'class="write-row' | wc -l | tr -d ' ')"
check "記録に調整のタイトルへのリンクと結果が出る" "yes:yes:yes" \
  "$(echo "$HTML" | tr -d '\n\t' | grep -q "href=\"/e/$WEV\"[^>]*>E2E MCP 回答</a>" && echo yes || echo no):$(has '保存した' "$HTML"):$(has '拒否(募集停止中)' "$HTML")"
check "他人の設定画面には出ない" "no" "$(has 'アプリからの書き込み' "$(curl -s "$BASE/settings" -H "Cookie: $CAROL")")"

# レート制限: 直近 60 秒の記録が 20 件以上なら拒否(記録しない)
npx wrangler d1 execute makuai --local --command "DELETE FROM mcp_audit WHERE user_id='u_alice'" > /dev/null
for i in $(seq 1 20); do
  answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"yes\"}]}" > /dev/null
done
check "(20 回は通る)" "20" "$(audit_count "user_id='u_alice' AND outcome='ok'")"
R=$(answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"no\"}]}")
check "21 回目は拒否される" "true" "$(jget "$R" 'String(!!j.result.isError)')"
check "拒否された 21 回目は保存も記録もしない" "yes:20" "$(d1_json "SELECT mark FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.user_id='u_alice' AND a.slot_id='${WS[0]}'" 'r[0].mark'):$(audit_count "user_id='u_alice'")"
npx wrangler d1 execute makuai --local --command "DELETE FROM mcp_audit WHERE user_id='u_alice'" > /dev/null

# 同時に呼んでも上限(20 件)を超えない(仮の行を書いてから数え直す)
PIDS=()
for i in $(seq 1 25); do
  answer_call "$WAT" "{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"yes\"}]}" > "/tmp/makuai-e2e-par-$i.json" &
  PIDS+=($!)
done
for p in "${PIDS[@]}"; do wait "$p"; done
PAR_OK=$(for i in $(seq 1 25); do jget "$(cat "/tmp/makuai-e2e-par-$i.json")" 'j.result&&!j.result.isError?1:0'; done | awk '{s+=$1} END{print s+0}')
PAR_ROWS=$(audit_count "user_id='u_alice'")
check "25 件を同時に呼んでも、通るのと記録は 20 件以下(通った数 = 記録の数)" "yes:yes" \
  "$([ "$PAR_OK" -ge 1 ] && [ "$PAR_OK" -le 20 ] && echo yes || echo no):$([ "$PAR_ROWS" = "$PAR_OK" ] && echo yes || echo no)"
rm -f /tmp/makuai-e2e-par-*.json
npx wrangler d1 execute makuai --local --command "DELETE FROM mcp_audit WHERE user_id='u_alice'" > /dev/null

# 書込つきで接続 → 連携解除 → 同じクライアントで読み取りだけで再接続: 期限内の旧トークンでも書けない
C_STEP=$(new_client)
OLDW=$(jget "$(AUTH_SCOPE="$WSCOPE" connect "$C_STEP")" 'j.access_token')
check "(解除前の旧トークンには answer_event がある)" "true" "$(jget "$(mcp_call "$OLDW" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')" 'j.result.tools.some(t=>t.name==="answer_event")')"
STEP_CONSENT=$(d1_json "SELECT id FROM oauth_consent WHERE client_id='$C_STEP' AND user_id='u_alice'" 'r[0].id')
curl -s -o /dev/null -X POST "$BASE/settings?/revokeConnection" -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "consent_id=$STEP_CONSENT"
connect "$C_STEP" > /dev/null
check "(読み取りだけで再接続した同意に answers:write が無い)" "no" "$(has 'answers:write' "$(d1_json "SELECT scopes FROM oauth_consent WHERE client_id='$C_STEP'" 'r[0].scopes')")"
check "旧トークンの tools/list に answer_event が無い(同意の scopes でも絞る)" "false" "$(jget "$(mcp_call "$OLDW" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')" 'j.result.tools.some(t=>t.name==="answer_event")')"
HDR=$(curl -s -D - -o /dev/null -X POST "$BASE/mcp" -H "Authorization: Bearer $OLDW" -H 'Content-Type: application/json' -H "$MCP_ACCEPT" \
  --data-binary "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"answer_event\",\"arguments\":{\"event_id\":\"$WEV\",\"marks\":[{\"slot_id\":\"${WS[0]}\",\"mark\":\"no\"}]}}}" | tr -d '\r')
check "旧トークンの answer_event は HTTP 403 insufficient_scope" "403:yes" "$(echo "$HDR" | head -1 | cut -d' ' -f2):$(has 'error="insufficient_scope"' "$(echo "$HDR" | grep -i '^www-authenticate:')")"
check "(旧トークンでは保存されない)" "yes" "$(d1_json "SELECT mark FROM answers a JOIN participants p ON a.participant_id=p.id WHERE p.user_id='u_alice' AND a.slot_id='${WS[0]}'" 'r[0].mark')"
npx wrangler d1 execute makuai --local --command "UPDATE oauth_consent SET scopes='\"[\\\"offline_access\\\"]\"' WHERE client_id='$C_STEP'" > /dev/null
check "同意に events:read が無ければ、トークンにあっても 403" "403" "$(mcp_status "$OLDW")"
npx wrangler d1 execute makuai --local --command "DELETE FROM mcp_audit WHERE user_id='u_alice'" > /dev/null

# 要求が answers:write だけのときは外せない(チェックボックスにしない)
C_WO=$(new_client)
read -r _ CWO <<< "$(pkce)"
HTML=$(curl -s "$(AUTH_SCOPE="offline_access answers:write" authorize "$C_WO" "$CWO" -H "Cookie: $ALICE" | cut -d' ' -f2)" -H "Cookie: $ALICE")
check "answers:write だけの要求ではチェックボックスを出さず、権限の行として出す" "no:yes" "$(has 'type="checkbox"' "$HTML"):$(echo "$HTML" | tr -d '\n\t' | sed 's/<!--[^>]*-->//g' | grep -q '<li[^>]*>あなたの ○△× を登録・変更する</li>' && echo yes || echo no)"

# 同意画面: answers:write はチェックボックス(既定オン)。外して許可すると読み取りだけの接続
C_RO=$(new_client)
read -r _ CRO <<< "$(pkce)"
LOC=$(AUTH_SCOPE="$WSCOPE" authorize "$C_RO" "$CRO" -H "Cookie: $ALICE" | cut -d' ' -f2)
HTML=$(curl -s "$LOC" -H "Cookie: $ALICE" | tr -d '\n\t')
check "answers:write を求める同意画面にチェックボックス(既定オン)" "yes:yes" \
  "$(echo "$HTML" | grep -q '<input type="checkbox"[^>]*checked' && echo yes || echo no):$(has 'あなたの ○△× を登録・変更する' "$HTML")"
check "events:read だけを求める同意画面にはチェックボックスが無い" "no" "$(has 'type="checkbox"' "$(curl -s "$(authorize "$C_RO" "$CRO" -H "Cookie: $ALICE" | cut -d' ' -f2)" -H "Cookie: $ALICE")")"
read -r VRO CRO <<< "$(pkce)"
LOC=$(AUTH_SCOPE="$WSCOPE" authorize "$C_RO" "$CRO" -H "Cookie: $ALICE" | cut -d' ' -f2)
CON=$(curl -s -X POST "$BASE/api/auth/oauth2/consent" -H "Cookie: $ALICE" -H "$ORIGIN" -H 'Content-Type: application/json' \
  --data-binary "$(node -e 'console.log(JSON.stringify({accept:true,scope:"offline_access events:read",oauth_query:process.argv[1]}))' "${LOC#*\?}")")
ROAT=$(jget "$(exchange "$C_RO" "$(jget "$CON" 'new URL(j.url).searchParams.get("code")')" "$VRO")" 'j.access_token')
check "書き込みを外して許可すると、tools/list に answer_event が無い" "get_event,list_my_events" "$(jget "$(mcp_call "$ROAT" '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')" 'j.result.tools.map(t=>t.name).sort().join(",")')"
check "(その同意に answers:write が無い)" "no" "$(has 'answers:write' "$(d1_json "SELECT scopes FROM oauth_consent WHERE client_id='$C_RO'" 'r[0].scopes')")"

# 0006 の UPDATE: 前に登録されたクライアント(scopes が events:read まで)も answers:write を求められるようになる
C_OLD=$(new_client)
npx wrangler d1 execute makuai --local --command "UPDATE oauth_client SET scopes='\"[\\\"offline_access\\\",\\\"events:read\\\"]\"' WHERE client_id='$C_OLD'" > /dev/null
read -r VOLD COLD <<< "$(pkce)"
R=$(AUTH_SCOPE="$WSCOPE" authorize "$C_OLD" "$COLD" -H "Cookie: $ALICE")
check "(更新前の登録は answers:write を求めると invalid_scope)" "invalid_scope" "$(node -e 'console.log(new URL(process.argv[1]).searchParams.get("error"))' "$(echo "$R" | cut -d' ' -f2)")"
npx wrangler d1 execute makuai --local --command "$(sed -n '/^UPDATE `oauth_client`/,/;$/p' migrations/0006_mcp_audit.sql)" > /dev/null
R=$(AUTH_SCOPE="$WSCOPE" authorize "$C_OLD" "$COLD" -H "Cookie: $ALICE")
check "0006 の UPDATE のあとは同意画面へ進む" "302 $BASE/oauth/consent" "$(echo "$R" | sed 's/?.*//')"
clear_register_log

echo "== O9. リフレッシュと同意の取り消し"
TOK2=$(refresh "$CID" "$RT")
AT2=$(jget "$TOK2" 'j.access_token'); RT2=$(jget "$TOK2" 'j.refresh_token')
check "リフレッシュで新しいアクセストークンが出る" "yes" "$([ "$AT2" != undefined ] && [ "$AT2" != "$AT" ] && echo yes || echo no)"
check "リフレッシュで新しいリフレッシュトークンが出る" "yes" "$([ "$RT2" != undefined ] && [ "$RT2" != "$RT" ] && echo yes || echo no)"
check "新しいアクセストークンで /mcp が通る" "200" "$(mcp_status "$AT2")"
npx wrangler d1 execute makuai --local --command "DELETE FROM oauth_consent WHERE client_id='$CID'" > /dev/null
HDR=$(curl -s -D - -o /dev/null -X POST "$BASE/mcp" -H "Authorization: Bearer $AT2" -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
check "同意の行を消すと、期限内のアクセストークンでも /mcp は 401" "401" "$(echo "$HDR" | head -1 | cut -d' ' -f2)"
check "その 401 にも resource_metadata=" "yes" "$(echo "$HDR" | grep -i '^www-authenticate:' | grep -q 'resource_metadata=' && echo yes || echo no)"

echo "== O10. 未使用クライアントの掃除(登録が成功したついで)"
clear_register_log
C_UNUSED=$(new_client)
C_LIVE=$(new_client); LIVE_TOK=$(connect "$C_LIVE")
C_REVOKED=$(new_client); connect "$C_REVOKED" > /dev/null
check "(生きているリフレッシュトークンを用意できた)" "yes" "$([ "$(jget "$LIVE_TOK" 'j.refresh_token')" != undefined ] && echo yes || echo no)"
OLD=$(node -e 'console.log(Date.now()-8*86400000)'); OLDLOG=$(node -e 'console.log(Date.now()-25*3600000)')
npx wrangler d1 execute makuai --local --command "
DELETE FROM oauth_consent WHERE client_id='$C_REVOKED'; DELETE FROM oauth_refresh_token WHERE client_id='$C_REVOKED';
UPDATE oauth_client SET created_at=$OLD WHERE client_id IN ('$C_UNUSED','$C_LIVE','$C_REVOKED');
INSERT INTO oauth_register_log (id, ip_hash, created_at) VALUES ('old_log', 'x', $OLDLOG);" > /dev/null
check "次の登録は 201" "201" "$(register "$LOOPBACK_REG" | head -1)"
check "8 日前の未使用クライアントは消える" "0" "$(d1_json "SELECT COUNT(*) c FROM oauth_client WHERE client_id='$C_UNUSED'" 'r[0].c')"
check "8 日前でも生きているリフレッシュトークンを持つクライアントは残る" "1" "$(d1_json "SELECT COUNT(*) c FROM oauth_client WHERE client_id='$C_LIVE'" 'r[0].c')"
check "8 日前で解除済み(同意もトークンも無い)のクライアントは消える" "0" "$(d1_json "SELECT COUNT(*) c FROM oauth_client WHERE client_id='$C_REVOKED'" 'r[0].c')"
check "消えたクライアントの紐付け(oauth_client_resource)も消える" "0" "$(d1_json "SELECT COUNT(*) c FROM oauth_client_resource WHERE client_id IN ('$C_UNUSED','$C_REVOKED')" 'r[0].c')"
check "25 時間前の登録記録は消える" "0" "$(d1_json "SELECT COUNT(*) c FROM oauth_register_log WHERE id='old_log'" 'r[0].c')"
check "残ったクライアントのトークンは引き続き使える" "200" "$(mcp_status "$(jget "$LIVE_TOK" 'j.access_token')")"
clear_register_log

# --- 同意画面・ログイン復帰・連携中のアプリ(#61) ---
decide() { # decide <同意画面へのリダイレクト先> <true|false> -> 同意 API の応答 JSON
  local q="${1#*\?}"
  curl -s -X POST "$BASE/api/auth/oauth2/consent" -H "Cookie: $ALICE" -H "$ORIGIN" -H 'Content-Type: application/json' \
    --data-binary "$(node -e 'console.log(JSON.stringify({accept:process.argv[2]==="true",oauth_query:process.argv[1]}))' "$q" "$2")"
}
reg_named() { # reg_named <client_name> <redirect_uri> -> client_id
  jget "$(register "$(node -e 'console.log(JSON.stringify({client_name:process.argv[1],redirect_uris:[process.argv[2]],token_endpoint_auth_method:"none"}))' "$1" "$2")" | tail -n +2)" 'j.client_id'
}
consent_page() { # consent_page <client_id> <redirect_uri> -> "<同意画面の URL>"(ログイン済みの認可要求のリダイレクト先)
  local v c
  read -r v c <<< "$(pkce)"
  AUTH_REDIRECT="$2" authorize "$1" "$c" -H "Cookie: $ALICE" | cut -d' ' -f2
}

echo "== O11. 同意画面(/oauth/consent)"
clear_register_log
CLAUDE_CB="https://claude.ai/api/mcp/auth_callback"
C_HTTPS=$(reg_named "E2E Claude" "$CLAUDE_CB")
LOC=$(consent_page "$C_HTTPS" "$CLAUDE_CB")
check "(https の戻り先で同意画面へ送られる)" "$BASE/oauth/consent" "${LOC%%\?*}"
CODE=$(curl -s -o /tmp/makuai-e2e-consent.html -w '%{http_code}' "$LOC" -H "Cookie: $ALICE")
HTML=$(cat /tmp/makuai-e2e-consent.html)
check "ログイン済みの同意画面は 200" "200" "$CODE"
check "戻り先のホスト名が見出しに出る" "yes" "$(echo "$HTML" | grep -q 'class="host[^"]*">claude.ai<' && echo yes || echo no)"
check "\"<名前>\" と名乗るアプリ が出る(閉じ引用符は省略の外)" "yes" "$(echo "$HTML" | tr -d '\n\t' | grep -q '>"<span class="name[^"]*"[^>]*>E2E Claude</span>"</span>' && has 'と名乗るアプリ' "$HTML")"
check "「makuai が確認したものではありません」が出る" "yes" "$(has 'makuai が確認したものではありません' "$HTML")"
check "戻り先のホスト名が名前より先に出る" "yes" "$(node -e 'const h=process.argv[1];const a=h.indexOf(">claude.ai<"),b=h.indexOf(">E2E Claude</span>");console.log(a>=0&&b>=0&&a<b?"yes":"no")' "$HTML")"
check "許可するボタンが出る" "yes" "$(has '許可する</button>' "$(echo "$HTML" | tr -d '\n\t')")"
check "https の戻り先では端末内の注意を出さない" "no" "$(echo "$HTML" | grep -q 'この端末で<wbr[^>]*>動いているアプリ' && echo yes || echo no)"

C_XSS=$(reg_named '<script>alert(1)</script>' "$CLAUDE_CB")
HTML=$(curl -s "$(consent_page "$C_XSS" "$CLAUDE_CB")" -H "Cookie: $ALICE")
check "名前の <script> はタグとして出ない" "no" "$(has '<script>alert(1)' "$HTML")"
check "名前の <script> はエスケープされて出る" "yes" "$(has '&lt;script>alert(1)&lt;/script>' "$HTML")"

C_LOOP=$(new_client)
HTML=$(curl -s "$(consent_page "$C_LOOP" "$REDIRECT")" -H "Cookie: $ALICE")
check "ループバックの戻り先は「この端末で動いているアプリ」" "yes" "$(echo "$HTML" | grep -q 'この端末で<wbr[^>]*>動いているアプリ' && echo yes || echo no)"
check "ループバックの注意書きが出る" "yes" "$(has '同じ端末の別のプログラムが受け取る可能性があります' "$HTML")"
check "ループバックは登録と違うポートでも許可ボタンが出る" "yes" "$(has '許可する</button>' "$(echo "$HTML" | tr -d '\n\t')")"

C_NONAME=$(jget "$(register '{"redirect_uris":["https://claude.ai/api/mcp/auth_callback"],"token_endpoint_auth_method":"none"}' | tail -n +2)" 'j.client_id')
HTML=$(curl -s "$(consent_page "$C_NONAME" "$CLAUDE_CB")" -H "Cookie: $ALICE")
check "名前なしは「名前のないアプリ」" "yes" "$(has '名前のないアプリ' "$HTML")"

LOC=$(consent_page "$C_HTTPS" "$CLAUDE_CB")
EVIL=$(node -e 'const u=new URL(process.argv[1]);u.searchParams.set("redirect_uri","https://evil.example/cb");console.log(u.toString())' "$LOC")
HTML=$(curl -s "$EVIL" -H "Cookie: $ALICE")
check "redirect_uri を登録外に書き換えると許可ボタンを出さない" "no" "$(has '許可する</button>' "$(echo "$HTML" | tr -d '\n\t')")"
check "登録外の戻り先のホスト名は出さない" "no" "$(has 'evil.example' "$HTML")"
EVIL=$(node -e 'const u=new URL(process.argv[1]);u.searchParams.set("client_id","no-such-client");console.log(u.toString())' "$LOC")
check "存在しない client_id でも許可ボタンを出さない" "no" "$(has '許可する</button>' "$(curl -s "$EVIL" -H "Cookie: $ALICE" | tr -d '\n\t')")"
EVIL=$(node -e 'const u=new URL(process.argv[1]);u.searchParams.delete("sig");console.log(u.toString())' "$LOC")
check "署名のない要求では許可ボタンを出さない" "no" "$(has '許可する</button>' "$(curl -s "$EVIL" -H "Cookie: $ALICE" | tr -d '\n\t')")"

# 戻り先を 2 つ登録したクライアント: 署名つきの要求の前に、もう 1 つの redirect_uri を足しても表示を変えさせない
C_TWO=$(jget "$(register "$(node -e 'console.log(JSON.stringify({client_name:"E2E Two",redirect_uris:[process.argv[1],"https://other.example/cb"],token_endpoint_auth_method:"none"}))' "$CLAUDE_CB")" | tail -n +2)" 'j.client_id')
LOC=$(consent_page "$C_TWO" "$CLAUDE_CB")
check "(戻り先 2 つのクライアントも、署名どおりなら許可ボタンが出る)" "yes" "$(has '許可する</button>' "$(curl -s "$LOC" -H "Cookie: $ALICE" | tr -d '\n\t')")"
EVIL="${LOC%%\?*}?redirect_uri=$(node -e 'console.log(encodeURIComponent("https://other.example/cb"))')&${LOC#*\?}"
HTML=$(curl -s "$EVIL" -H "Cookie: $ALICE")
check "redirect_uri を前に足した要求では許可ボタンを出さない" "no" "$(has '許可する</button>' "$(echo "$HTML" | tr -d '\n\t')")"
check "前に足した redirect_uri のホスト名は出さない" "no" "$(has 'other.example' "$HTML")"
EVIL="${LOC%%\?*}?client_id=$C_HTTPS&${LOC#*\?}"
check "client_id を前に足した要求でも許可ボタンを出さない" "no" "$(has '許可する</button>' "$(curl -s "$EVIL" -H "Cookie: $ALICE" | tr -d '\n\t')")"

C_LONG=$(reg_named "E2E Long" "https://claude.ai.auth-callback.example.evil.example/cb")
HTML=$(curl -s "$(consent_page "$C_LONG" "https://claude.ai.auth-callback.example.evil.example/cb")" -H "Cookie: $ALICE")
check "長いホスト名は末尾 2 ラベルを主に、その前を薄く出す" "yes" "$(echo "$HTML" | tr -d '\n\t' | sed 's/<!--[^>]*-->//g' | grep -q 'class="host-prefix[^"]*">claude.ai.auth-callback.example.</span><span class="host-domain[^"]*">evil.example</span>' && echo yes || echo no)"

for P in /oauth/consent /; do
  H=$(curl -s -o /dev/null -D - "$BASE$P" -H "Cookie: $ALICE" | tr -d '\r')
  check "$P の応答に frame-ancestors 'none' と X-Frame-Options: DENY" "yes:yes" \
    "$(echo "$H" | grep -qi "^content-security-policy:.*frame-ancestors 'none'" && echo yes || echo no):$(echo "$H" | grep -qi '^x-frame-options: DENY$' && echo yes || echo no)"
done

check "未ログインの同意画面は /login へ" "302 $BASE/login" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$LOC" | sed 's/?.*//')"

echo "== O12. ログインして認可の続きへ戻る"
read -r VER CH <<< "$(pkce)"
R=$(authorize "$C_LOOP" "$CH")
LOGIN=$(echo "$R" | cut -d' ' -f2)
check "(未ログインの認可要求は /login へ)" "$BASE/login" "${LOGIN%%\?*}"
check "未ログインの /login は 200" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$LOGIN")"
R=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$LOGIN" -H "Cookie: $ALICE")
check "ログイン後の /login は認可の続きへ" "303 $BASE/api/auth/oauth2/authorize" "$(echo "$R" | sed 's/?.*//')"
R=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$(echo "$R" | cut -d' ' -f2)" -H "Cookie: $ALICE")
check "認可の続きは同意画面へ" "302 $BASE/oauth/consent" "$(echo "$R" | sed 's/?.*//')"
check "戻った同意画面に許可ボタンが出る" "yes" "$(has '許可する</button>' "$(curl -s "$(echo "$R" | cut -d' ' -f2)" -H "Cookie: $ALICE" | tr -d '\n\t')")"
OQ=$(node -e 'const u=new URL(process.argv[1]);console.log(u.search.slice(1))' "$LOGIN")
GOOGLE=$(curl -s -X POST "$BASE/api/auth/sign-in/social" -H "$ORIGIN" -H 'Content-Type: application/json' \
  --data-binary "$(node -e 'console.log(JSON.stringify({provider:"google",callbackURL:"/",oauth_query:process.argv[1]}))' "$OQ")")
check "Google ログインの開始は署名つきの oauth_query を受け付ける" "accounts.google.com" "$(jget "$GOOGLE" 'j.url ? new URL(j.url).hostname : j.error ?? JSON.stringify(j)')"

echo "== O13. 許可しない"
LOC=$(consent_page "$C_LOOP" "$REDIRECT")
DENY=$(jget "$(decide "$LOC" false)" 'j.url')
check "許可しないと戻り先に error=access_denied" "http://127.0.0.1:3118/callback:access_denied" "$(echo "$DENY" | sed 's/?.*//'):$(node -e 'console.log(new URL(process.argv[1]).searchParams.get("error"))' "$DENY")"
check "許可しないとコードは出ない" "no" "$(echo "$DENY" | grep -q '[?&]code=' && echo yes || echo no)"

echo "== O14. 連携中のアプリ(設定画面)"
C_TWIN1=$(reg_named "E2E Twin" "$REDIRECT"); C_TWIN2=$(reg_named "E2E Twin" "$REDIRECT")
connect "$C_TWIN1" > /dev/null; connect "$C_TWIN2" > /dev/null
HTML=$(curl -s "$BASE/settings" -H "Cookie: $ALICE")
check "同じ名前で 2 回許可すると一覧に 2 行" "2" "$(echo "$HTML" | grep -o '>"E2E Twin"<' | wc -l | tr -d ' ')"
check "許可した日が出る" "yes" "$(echo "$HTML" | grep -q '許可した日 [0-9]\{4\}/[0-9]\{1,2\}/[0-9]\{1,2\}' && echo yes || echo no)"
check "最後に使った日が出る(リフレッシュトークンの発行)" "yes" "$(echo "$HTML" | grep -q '最後に使った日 [0-9]\{4\}/' && echo yes || echo no)"
C_MULTI=$(jget "$(register "$(node -e 'console.log(JSON.stringify({client_name:"E2E Multi",redirect_uris:["https://app.example/cb",process.argv[1]],token_endpoint_auth_method:"none"}))' "$REDIRECT")" | tail -n +2)" 'j.client_id')
connect "$C_MULTI" > /dev/null
HTML=$(curl -s "$BASE/settings" -H "Cookie: $ALICE")
check "戻り先が複数あるクライアントは全ホストを「、」区切りで出す" "yes" "$(has 'app.example、127.0.0.1' "$HTML")"
check "サインアウトでは切れない旨が出る" "yes" "$(has 'ログアウトしても連携は切れません' "$HTML")"

C_REV=$(new_client); TOKR=$(connect "$C_REV")
ATR=$(jget "$TOKR" 'j.access_token'); RTR=$(jget "$TOKR" 'j.refresh_token')
check "(解除前はトークンで /mcp が通る)" "200" "$(mcp_status "$ATR")"
CONSENT_ID=$(d1_json "SELECT id FROM oauth_consent WHERE client_id='$C_REV' AND user_id='u_alice'" 'r[0].id')
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/settings?/revokeConnection" \
  -H "Cookie: $BOB" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "consent_id=$CONSENT_ID")
check "他人の連携は解除できない(404)" "404" "$CODE"
check "(他人の解除のあとも同意は残る)" "1" "$(d1_json "SELECT COUNT(*) c FROM oauth_consent WHERE id='$CONSENT_ID'" 'r[0].c')"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/settings?/revokeConnection" \
  -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "consent_id=$CONSENT_ID")
check "本人の「連携を解除」は 200" "200" "$CODE"
check "解除後は期限内のアクセストークンでも /mcp が 401" "401" "$(mcp_status "$ATR")"
check "解除後のリフレッシュは invalid_grant" "invalid_grant" "$(jget "$(refresh "$C_REV" "$RTR")" 'j.error')"
check "解除後、同意・リフレッシュトークンの行が無い" "0:0" "$(d1_json "SELECT (SELECT COUNT(*) FROM oauth_consent WHERE client_id='$C_REV') || ':' || (SELECT COUNT(*) FROM oauth_refresh_token WHERE client_id='$C_REV') n" 'r[0].n')"
CODE=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/settings?/revokeConnection" \
  -H "Cookie: $ALICE" -H "$ORIGIN" -H "$ACCEPT" --data-urlencode "consent_id=$CONSENT_ID")
check "解除済みの連携をもう一度解除すると 404" "404" "$CODE"
clear_register_log
