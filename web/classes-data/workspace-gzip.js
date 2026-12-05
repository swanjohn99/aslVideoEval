// Phase 1: compress the entire workspace once, then split the gzip bytes.
// These ordered parts are slices of one gzip stream, not separate gzip files.
// The existing Classes2 save transport is unchanged until it supports this format.
export const MAX_PART_SIZE = 1_800_000;

async function gzip(json) {
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function splitCompressedWorkspace(compressed) {
    const parts = [];
    for (let i = 0; i < compressed.length; i += MAX_PART_SIZE) {
        parts.push(compressed.slice(i, i + MAX_PART_SIZE));
    }
    return parts;
}

export async function encodeWorkspaceParts(workspace) {
    const json = JSON.stringify(workspace);
    const compressed = await gzip(json);
    return splitCompressedWorkspace(compressed);
}
