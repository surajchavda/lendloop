#!/usr/bin/env bash
# Fails if anything that looks like a secret is in a file git would commit.
#   npm run secrets:scan
# Three checks:
#   1. known key formats (Clerk, Convex deploy keys, private keys, bearer tokens)
#   2. long hex/base64 values assigned to secret-looking names
#   3. the real values from .env.local and n8n/.env, if those files exist,
#      must not appear anywhere in the repo (compared without printing them)
# Uses gitleaks as well when it is installed.
set -uo pipefail
cd "$(dirname "$0")/.."

files=()
while IFS= read -r f; do files+=("$f"); done < <(git ls-files --cached --others --exclude-standard | grep -v -e '^package-lock.json$' -e '^scripts/secret-scan.sh$')
failed=0

report() { echo "FAIL  $1"; failed=1; }

# 1. Known formats.
patterns='sk_(live|test)_[A-Za-z0-9]{16,}|pk_(live|test)_[A-Za-z0-9+/=]{16,}|whsec_[A-Za-z0-9+/=]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|(prod|dev|preview):[a-z0-9-]+\|[A-Za-z0-9+/=]{20,}|Bearer [A-Za-z0-9._-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}'
hits=$(grep -nIE "$patterns" "${files[@]}" 2>/dev/null | cut -c1-120)
[ -n "$hits" ] && report "known secret format:" && echo "$hits"

# 2. Secret-looking assignments with a real-looking value.
hits=$(grep -nIEi '(secret|token|password|api_?key)[A-Z_a-z]*["'"'"']?\s*[:=]\s*["'"'"']?[A-Za-z0-9+/_-]{24,}' "${files[@]}" 2>/dev/null \
  | grep -v -e 'process\.env' -e '\$env\.' -e '\${' | cut -c1-120)
[ -n "$hits" ] && report "secret-looking assignment:" && echo "$hits"

# 3. Actual local secret values must not be in the repo.
for envfile in .env.local n8n/.env; do
  [ -f "$envfile" ] || continue
  while IFS='=' read -r name value; do
    case "$name" in ''|\#*) continue ;; esac
    value="${value%\"}"; value="${value#\"}"
    # Only secrets: skip URLs, deployment names and other short or public values.
    case "$name" in *SECRET*|*KEY*|*TOKEN*|*PASSWORD*) ;; *) continue ;; esac
    case "$name" in NEXT_PUBLIC_*) continue ;; esac
    [ "${#value}" -ge 16 ] || continue
    if grep -qIF -- "$value" "${files[@]}" 2>/dev/null; then
      report "the value of $name from $envfile appears in: $(grep -lIF -- "$value" "${files[@]}" | tr '\n' ' ')"
    fi
  done < "$envfile"
done

# Env files themselves must stay untracked.
tracked=$(git ls-files | grep -E '(^|/)\.env' | grep -v '\.env\.example$')
[ -n "$tracked" ] && report "env file is tracked by git: $tracked"

if command -v gitleaks > /dev/null; then
  # Scan a copy of exactly the files git would commit, so ignored files that
  # are supposed to hold secrets (.env.local, n8n/.env) are not reported.
  staging="$(mktemp -d)"
  trap 'rm -rf "$staging"' EXIT
  git ls-files --cached --others --exclude-standard | grep -v '^package-lock.json$' \
    | while IFS= read -r f; do [ -f "$f" ] && mkdir -p "$staging/$(dirname "$f")" && cp "$f" "$staging/$f"; done
  if gitleaks dir "$staging" --no-banner --redact > /dev/null 2>&1; then
    echo "PASS  gitleaks: no leaks"
  else
    report "gitleaks found something (run gitleaks on the committed files with --redact)"
  fi
else
  echo "note  gitleaks is not installed; ran the built-in checks only"
fi

[ "$failed" -eq 0 ] && echo "PASS  no secrets found in ${#files[@]} files"
exit "$failed"
