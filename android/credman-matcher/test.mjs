// Runs the issuance matcher with fake Credential Manager host imports.
import {readFileSync} from 'node:fs';
import {WASI} from 'node:wasi';

const wasmPath = process.argv[2];
const icon = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const optionsJson = (allowlist) =>
  JSON.stringify({
    display: {title: 'CredIssuer Wallet', subtitle: 'Save to CredIssuer Wallet', icon: {start: 4, length: icon.length}},
    ...(allowlist ? {issuer_allowlist: allowlist} : {}),
  });
const blob = (allowlist) => {
  const off = Buffer.alloc(4);
  off.writeInt32LE(4 + icon.length);
  return Buffer.concat([off, icon, Buffer.from(optionsJson(allowlist))]);
};
const offer = {
  credential_issuer: 'https://issuer.uidai.gov.in',
  credential_configuration_ids: ['aadhaar'],
  grants: {'urn:ietf:params:oauth:grant-type:pre-authorized_code': {'pre-authorized_code': 'x'}},
};

async function run(name, request, options, expected) {
  const mod = await WebAssembly.compile(readFileSync(wasmPath));
  const wasi = new WASI({version: 'preview1', returnOnExit: true});
  const entries = [];
  let mem;
  const req = Buffer.from(JSON.stringify(request));
  const str = (p) => {
    if (!p) return null;
    const b = new Uint8Array(mem.buffer);
    let e = p;
    while (b[e]) e++;
    return Buffer.from(b.slice(p, e)).toString();
  };
  const instance = await WebAssembly.instantiate(mod, {
    wasi_snapshot_preview1: wasi.wasiImport,
    credman: {
      GetRequestSize: (p) => new DataView(mem.buffer).setUint32(p, req.length, true),
      GetRequestBuffer: (p) => new Uint8Array(mem.buffer).set(req, p),
      GetCredentialsSize: (p) => new DataView(mem.buffer).setUint32(p, options.length, true),
      ReadCredentialsBuffer: (p, off, len) => {
        new Uint8Array(mem.buffer).set(options.subarray(off, off + len), p);
        return len;
      },
      AddStringIdEntry: (id, iconP, iconLen, title, subtitle) =>
        entries.push({id: str(id), iconLen, title: str(title), subtitle: str(subtitle)}),
    },
  });
  mem = instance.exports.memory;
  wasi.start(instance);
  const ok = entries.length === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(entries)}`);
  if (!ok) process.exitCode = 1;
}

await run('openid4vci-v1 offer', {requests: [{protocol: 'openid4vci-v1', data: offer}]}, blob(), 1);
await run('openid4vci1.0 offer', {requests: [{protocol: 'openid4vci1.0', data: offer}]}, blob(), 1);
await run('bare openid4vci', {requests: [{protocol: 'openid4vci', data: offer}]}, blob(), 1);
await run('unknown protocol, offer data', {requests: [{protocol: 'uidai-wallet', data: offer}]}, blob(), 1);
await run('offer as JSON string', {requests: [{protocol: 'x', data: JSON.stringify(offer)}]}, blob(), 1);
await run('two requests, one entry', {requests: [{protocol: 'openid4vci-v1', data: offer}, {protocol: 'openid4vci1.0', data: offer}]}, blob(), 1);
await run('openid4vp request', {requests: [{protocol: 'openid4vp-v1-unsigned', data: {dcql_query: {}}}]}, blob(), 0);
await run('allowlist hit', {requests: [{protocol: 'openid4vci-v1', data: offer}]}, blob(['https://issuer.uidai.gov.in']), 1);
await run('allowlist miss', {requests: [{protocol: 'openid4vci-v1', data: offer}]}, blob(['https://other.example']), 0);
await run('garbage request', {nope: 1}, blob(), 0);
