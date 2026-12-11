// Runs the inline issuance matcher with fake Credential Manager host imports.
import {readFileSync} from 'node:fs';
import {WASI} from 'node:wasi';

const wasmPath = process.argv[2];
const icon = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const entries = [
  {id: 'uidai|aadhaar', format: 'mso_mdoc', type: 'in.gov.uidai.aadhaar.1', subtitle: 'Add a digital Aadhaar'},
  {id: 'dmv|mdl', format: 'mso_mdoc', type: 'org.iso.18013.5.1.mDL', subtitle: 'Add mDL'},
  {id: 'acme|pid', format: 'dc+sd-jwt', type: 'urn:eudi:pid:1', subtitle: 'Add PID'},
];
const blob = (list = entries) => {
  const json = JSON.stringify({title: 'CredIssuer Wallet', icon: {start: 4, length: icon.length}, entries: list});
  const off = Buffer.alloc(4);
  off.writeInt32LE(4 + icon.length);
  return Buffer.concat([off, icon, Buffer.from(json)]);
};
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const mdocQuery = (doctype) => ({
  dcql_query: {credentials: [{id: 'c', format: 'mso_mdoc', meta: {doctype_value: doctype}, claims: [{path: [doctype, 'x']}]}]},
});
const sdJwtQuery = (format, vcts) => ({
  dcql_query: {credentials: [{id: 'c', format, meta: {vct_values: vcts}}]},
});

async function run(name, request, options, expectedIds) {
  const mod = await WebAssembly.compile(readFileSync(wasmPath));
  const wasi = new WASI({version: 'preview1', returnOnExit: true});
  const added = [];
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
      AddInlineIssuanceEntry: (id, iconP, iconLen, title, subtitle) =>
        added.push({id: str(id), iconLen, title: str(title), subtitle: str(subtitle)}),
    },
  });
  mem = instance.exports.memory;
  wasi.start(instance);
  const ids = added.map((e) => e.id);
  const ok = JSON.stringify(ids) === JSON.stringify(expectedIds) && added.every((e) => e.iconLen === icon.length && e.title === 'CredIssuer Wallet');
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${JSON.stringify(added)}`);
  if (!ok) process.exitCode = 1;
}

const unsigned = (data) => ({requests: [{protocol: 'openid4vp-v1-unsigned', data}]});
await run('aadhaar mdoc (demo.snapkyc shape)', unsigned({response_mode: 'dc_api', ...mdocQuery('in.gov.uidai.aadhaar.1')}), blob(), ['uidai|aadhaar']);
await run('mDL mdoc', unsigned(mdocQuery('org.iso.18013.5.1.mDL')), blob(), ['dmv|mdl']);
await run('unknown doctype', unsigned(mdocQuery('org.example.other')), blob(), []);
await run('sd-jwt dc+sd-jwt', unsigned(sdJwtQuery('dc+sd-jwt', ['urn:eudi:pid:1'])), blob(), ['acme|pid']);
await run('sd-jwt vc+sd-jwt alias', unsigned(sdJwtQuery('vc+sd-jwt', ['x', 'urn:eudi:pid:1'])), blob(), ['acme|pid']);
await run('format mismatch', unsigned(sdJwtQuery('dc+sd-jwt', ['org.iso.18013.5.1.mDL'])), blob(), []);
await run('data as JSON string', unsigned(JSON.stringify(mdocQuery('in.gov.uidai.aadhaar.1'))), blob(), ['uidai|aadhaar']);
await run('signed request (compact JWS)',
  {requests: [{protocol: 'openid4vp-v1-signed', data: {request: `${b64url({alg: 'ES256'})}.${b64url(mdocQuery('org.iso.18013.5.1.mDL'))}.sig`}}]},
  blob(), ['dmv|mdl']);
await run('multisigned request',
  {requests: [{protocol: 'openid4vp-v1-multisigned', data: {request: {payload: b64url(mdocQuery('in.gov.uidai.aadhaar.1')), signatures: []}}}]},
  blob(), ['uidai|aadhaar']);
await run('legacy providers', {providers: [{protocol: 'openid4vp', request: JSON.stringify(mdocQuery('org.iso.18013.5.1.mDL'))}]}, blob(), ['dmv|mdl']);
await run('two credentials, two entries',
  unsigned({dcql_query: {credentials: [mdocQuery('org.iso.18013.5.1.mDL').dcql_query.credentials[0], mdocQuery('in.gov.uidai.aadhaar.1').dcql_query.credentials[0]]}}),
  blob(), ['uidai|aadhaar', 'dmv|mdl']);
await run('same type in two requests, one entry',
  {requests: [{protocol: 'openid4vp-v1-unsigned', data: mdocQuery('org.iso.18013.5.1.mDL')}, {protocol: 'openid4vp-v1-signed', data: {request: `x.${b64url(mdocQuery('org.iso.18013.5.1.mDL'))}.y`}}]},
  blob(), ['dmv|mdl']);
await run('iso mdoc protocol ignored', {requests: [{protocol: 'org-iso-mdoc', data: {deviceRequest: 'xx'}}]}, blob(), []);
await run('no obtainable cards', unsigned(mdocQuery('in.gov.uidai.aadhaar.1')), blob([]), []);
await run('bad JWS payload', {requests: [{protocol: 'openid4vp-v1-signed', data: {request: 'a.!!!.c'}}]}, blob(), []);
await run('garbage request', {nope: 1}, blob(), []);
