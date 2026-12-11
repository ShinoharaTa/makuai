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
authorize() { # authorize <client_id> <challenge> [curl の追加引数...] -> "<HTTP コード> <リダイレクト先>"
  local cid="$1" ch="$2"; shift 2
  curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -G "$BASE/api/auth/oauth2/authorize" "$@" \
    --data-urlencode response_type=code --data-urlencode "client_id=$cid" --data-urlencode "redirect_uri=${AUTH_REDIRECT:-$REDIRECT}" \
    --data-urlencode "scope=offline_access events:read" --data-urlencode state=st1 --data-urlencode "code_challenge=$ch" \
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
check "scopes が offline_access と events:read" '["offline_access","events:read"]' "$(jget "$ROW" 'JSON.parse(j.scopes)')"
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

echo "== O8. /mcp(スタブ)"
HDR=$(curl -s -D - -o /dev/null -X POST "$BASE/mcp" -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
check "トークンなしの /mcp は 401" "401" "$(echo "$HDR" | head -1 | cut -d' ' -f2)"
check "WWW-Authenticate に resource_metadata=" "yes" "$(echo "$HDR" | grep -i '^www-authenticate:' | grep -q 'resource_metadata=' && echo yes || echo no)"
CODE=$(mcp_status "$AT")
check "トークンつきの /mcp は 401 でも 403 でもない" "200" "$CODE"
check "スタブは -32601 を返す" "-32601" "$(jget "$(curl -s -X POST "$BASE/mcp" -H "Authorization: Bearer $AT" -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":7,"method":"tools/list"}')" 'j.error.code+(j.id===7?"":"(id mismatch)")')"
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
