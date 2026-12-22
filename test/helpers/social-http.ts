export const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
export const author = 'urn:li:person:p0';
const cid = 'bafyreic3onupvnlbqhznr3tvn5a6q4tny2r63omorvnt4czw3ngzzscdlm';
const image = 'urn:li:image:mock';

export const endpoints = {
  x: 'https://api.x.com/2/tweets',
  bluesky: 'https://bsky.social/xrpc/com.atproto.repo.createRecord',
  linkedin: 'https://api.linkedin.com/rest/posts',
};
export const uploads = {
  x: ['https://api.x.com/2/media/upload', 'https://api.x.com/2/media/metadata'],
  bluesky: ['https://bsky.social/xrpc/com.atproto.repo.uploadBlob'],
  linkedin: [
    'https://api.linkedin.com/rest/images?action=initializeUpload',
    'https://www.linkedin.com/upload',
    'https://api.linkedin.com/rest/images/' + encodeURIComponent(image),
  ],
};

function uploadResponse(url: string, bytes: number) {
  switch (url) {
    case uploads.x[0]:
    case uploads.x[1]:
      return Response.json({ data: { id: '67890' } });
    case uploads.bluesky[0]:
      return Response.json({
        blob: {
          $type: 'blob',
          ref: { $link: cid },
          mimeType: 'image/jpeg',
          size: bytes,
        },
      });
    case uploads.linkedin[0]:
      return Response.json({
        value: { image, uploadUrl: uploads.linkedin[1] },
      });
    case uploads.linkedin[1]:
      return new Response(null, { status: 201 });
    case uploads.linkedin[2]:
      return Response.json({ id: image, status: 'AVAILABLE', owner: author });
    default:
      throw new Error('Unexpected upload request');
  }
}

function publishResponse(url: string) {
  switch (url) {
    case endpoints.x:
      return Response.json({ data: { id: '12345' } }, { status: 201 });
    case endpoints.bluesky:
      return Response.json({
        uri: 'at://' + did + '/app.bsky.feed.post/3m7km7wzy622b',
        cid,
      });
    case endpoints.linkedin:
      return new Response(null, {
        status: 201,
        headers: { 'x-restli-id': 'urn:li:share:12345' },
      });
    default:
      throw new Error('Unexpected publish request');
  }
}

export function simulatedNetwork(failure?: 'timeout' | 401 | 429) {
  const calls: Request[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    calls.push(request.clone());
    if (Object.values(endpoints).includes(request.url)) {
      await request.arrayBuffer();
      if (failure === 'timeout')
        throw new DOMException(
          'Simulated timeout after dispatch',
          'TimeoutError',
        );
      if (failure)
        return Response.json(
          { error: 'Simulated rejection' },
          { status: failure },
        );
      return publishResponse(request.url);
    }
    return uploadResponse(
      request.url,
      (await request.arrayBuffer()).byteLength,
    );
  };
  return { calls, fetch };
}
