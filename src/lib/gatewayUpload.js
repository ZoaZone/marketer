import { base44 } from "@/api/base44Client";

/**
 * uploadViaGateway — resilient replacement for base44.integrations.Core.UploadFile.
 *
 * Posts to the uploadViaGateway backend function, which tries the self-hosted
 * ZoaZone integrations gateway (Cloudflare R2) first and only falls back to
 * Base44's own metered upload (which fails outright while integration
 * credits are exhausted) if the gateway isn't configured or errors.
 *
 * Returns { file_url } to match the shape of UploadFile's response, so call
 * sites only need their import/call swapped.
 */
export async function uploadViaGateway({ file }) {
  if (!file) {
    throw new Error("uploadViaGateway: no file provided");
  }

  const data = await fileToBase64(file);

  const res = await base44.functions.invoke("uploadViaGateway", {
    filename: file.name,
    content_type: file.type || "application/octet-stream",
    data,
  });

  const result = res?.data ?? res;
  if (result?.error) throw new Error(result.error);
  return { file_url: result?.file_url };
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      const base64 = typeof result === "string" ? result.split(",")[1] : "";
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

export default uploadViaGateway;
