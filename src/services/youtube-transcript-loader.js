// youtube-transcript 1.3.0 sets "type": "module" but its "main" points at a
// CommonJS build, so import('youtube-transcript') throws
// "exports is not defined in ES module scope". Load its ESM build instead,
// and keep the package root as a fallback in case a later version fixes
// its entry point and moves the dist file.

const ESM_PATH = 'youtube-transcript/dist/youtube-transcript.esm.js';

async function loadYoutubeTranscript(importer = (spec) => import(spec)) {
  let mod;
  try {
    mod = await importer(ESM_PATH);
  } catch (esmErr) {
    try {
      mod = await importer('youtube-transcript');
    } catch (rootErr) {
      throw new Error(`youtube-transcript failed to load: ${esmErr.message}; ${rootErr.message}`);
    }
  }
  const YoutubeTranscript = mod && mod.YoutubeTranscript;
  if (!YoutubeTranscript || typeof YoutubeTranscript.fetchTranscript !== 'function') {
    throw new Error('youtube-transcript loaded without YoutubeTranscript.fetchTranscript');
  }
  return YoutubeTranscript;
}

module.exports = { loadYoutubeTranscript, ESM_PATH };
