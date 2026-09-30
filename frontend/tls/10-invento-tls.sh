#!/bin/sh
# Local HTTPS for the shop network (phones need HTTPS to use the camera).
#
# On first start this creates a private certificate authority ("InVenTO Local CA") and keeps it in
# the tls volume. Every start it (re)issues the server certificate if the addresses in TLS_HOSTS
# changed or it is close to expiry. Staff install the CA certificate once per phone
# (http://<ip>:5173/secure.html) and HTTPS then opens without warnings.
set -eu

DIR=/etc/invento-tls
mkdir -p "$DIR"
cd "$DIR"

# Addresses the certificate must cover: always localhost, plus TLS_HOSTS (IPs and/or names)
SANS="DNS:localhost,IP:127.0.0.1"
OLDIFS=$IFS; IFS=','
for h in ${TLS_HOSTS:-}; do
  h=$(echo "$h" | tr -d ' ')
  [ -z "$h" ] && continue
  if echo "$h" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'; then SANS="$SANS,IP:$h"; else SANS="$SANS,DNS:$h"; fi
done
IFS=$OLDIFS

if [ ! -s ca.key ] || [ ! -s ca.crt ]; then
  echo "invento-tls: creating local certificate authority"
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 3650 \
    -keyout ca.key -out ca.crt \
    -subj "/O=InVenTO/CN=InVenTO Local CA $(date +%Y%m%d%H%M)" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" >/dev/null 2>&1
  chmod 600 ca.key
  rm -f server.crt server.key sans.txt
fi

renew=0
[ -s server.crt ] && [ -s server.key ] || renew=1
[ "$(cat sans.txt 2>/dev/null)" = "$SANS" ] || renew=1
openssl x509 -checkend 2592000 -noout -in server.crt >/dev/null 2>&1 || renew=1   # < 30 days left

if [ "$renew" = 1 ]; then
  echo "invento-tls: issuing certificate for $SANS"
  openssl req -newkey rsa:2048 -nodes -sha256 -keyout server.key -out server.csr -subj "/O=InVenTO/CN=InVenTO" >/dev/null 2>&1
  cat > server.ext <<EOF
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$SANS
EOF
  # 397 days: within Apple's limit for TLS certificates; renewed automatically on restart
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 397 -sha256 \
    -extfile server.ext -out server.crt >/dev/null 2>&1
  chmod 600 server.key
  echo "$SANS" > sans.txt
  rm -f server.csr server.ext
fi

# Phones download the CA certificate from here (DER is what Android's installer likes best)
openssl x509 -in ca.crt -outform der -out ca.der 2>/dev/null
echo "invento-tls: ready — https on port 443 (${TLS_HOSTS:-localhost only})"
