async function downloadBounded(url, limit) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw new Error(`资源源返回 HTTP ${response.status}`);
    if (Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        throw new Error('下载超出大小限制');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw new Error('下载超出大小限制');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
}

module.exports = { downloadBounded };
