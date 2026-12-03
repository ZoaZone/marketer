import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

// Proxies a file upload to the self-hosted ZoaZone integrations gateway
// (Cloudflare R2-backed object storage), used as a resilient alternative to
// base44.integrations.Core.UploadFile, which spends Base44's shared
// integration-credit pool and fails outright whenever that pool is
// exhausted (as it currently is — see the app's own "integration credits
// limit" banner). This is the same gateway already wired up for the ABC
// app; it is a shared platform service, not specific to one app.
//
// The gateway's URL and API key live only here, read from this app's own
// environment variables via Deno.env.get(...) — never sent to the browser
// and never committed to git. Configure them in the Base44 dashboard's
// environment variables for this app (GATEWAY_UPLOAD_URL, GATEWAY_API_KEY)
// — same values as the ABC app's secrets of the same name.
//
// Falls back to base44.integrations.Core.UploadFile if the gateway isn't
// configured or the request to it fails, so adopting this never makes
// upload reliability worse than it already is.
//
// Request body: { filename, content_type, data } where `data` is the file's
// contents, base64-encoded (no data: URL prefix). Response: { file_url }.
Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch(() => null);
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { filename, content_type, data } = await req.json();
    if (!data) return Response.json({ error: 'No file data provided' }, { status: 400 });

    let bytes;
    try {
      bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    } catch {
      return Response.json({ error: 'Invalid file data encoding' }, { status: 400 });
    }

    const gatewayUrl = Deno.env.get('GATEWAY_UPLOAD_URL');
    const gatewayKey = Deno.env.get('GATEWAY_API_KEY');

    if (gatewayUrl && gatewayKey) {
      try {
        const blob = new Blob([bytes], { type: content_type || 'application/octet-stream' });
        const formData = new FormData();
        formData.append('file', blob, filename || 'upload.bin');

        const gatewayRes = await fetch(gatewayUrl, {
          method: 'POST',
          headers: { 'x-api-key': gatewayKey },
          body: formData,
        });

        if (gatewayRes.ok) {
          const result = await gatewayRes.json();
          return Response.json({ file_url: result.file_url });
        }
        console.warn(`[uploadViaGateway] gateway returned ${gatewayRes.status}, falling back to Base44`);
      } catch (e) {
        console.warn('[uploadViaGateway] gateway request failed, falling back to Base44:', (e as Error)?.message);
      }
    }

    // Fallback: Base44's own metered upload (last resort — spends integration
    // credits and will fail while the pool is exhausted, same as before this
    // function existed).
    const blobForBase44 = new Blob([bytes], { type: content_type || 'application/octet-stream' });
    const fileForBase44 = new File([blobForBase44], filename || 'upload.bin', { type: content_type || 'application/octet-stream' });
    const result = await base44.integrations.Core.UploadFile({ file: fileForBase44 });
    const file_url = result?.file_url ?? result?.url;
    if (!file_url) return Response.json({ error: 'Upload failed on every available path' }, { status: 502 });
    return Response.json({ file_url });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
