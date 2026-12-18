# Karaoke Maker

A browser-only karaoke experiment for static hosting, including GitHub Pages.
Each song has one card with **Original / Karaoke** playback. Try the five
included songs, or choose your own WAV and process it locally with a progress
indicator. No account, API key, audio upload, backend, or installed audio tool
is required.

The dark studio interface offers a focused A/B player.
Open **Source, license & track details** on a sample to see its provenance and
format notes. Playback decoration respects reduced-motion preferences.

## Your audio stays on your device

Your files are processed locally and are never uploaded.

Choose an uncompressed **PCM or IEEE-float WAV**, mono or stereo, **shorter than
600 seconds** and **no larger than 256 MiB**. Compressed WAV formats and other
audio containers are not supported. Use audio you have permission to process.

The page downloads its public runtime and Spleeter models, not your audio.
The two model files total about 37.54 MiB and can be cached by the browser for
later use. Cache availability depends on browser storage policy; clearing site
data or browser eviction can require another download. Model caching is not
permanent storage for your songs or a guarantee of offline availability.

Your selected audio and generated results live in the current tab. Download
results you want to keep before refreshing or closing it. Local results are
not added to the published sample library.

## Separation limits

The Spleeter 2-stem model estimates vocals and accompaniment; it does not
recover an official studio instrumental. Vocals can remain, instruments can
be damaged, and different songs behave differently. This model/reference
pipeline uses a spectral band of roughly **11 kHz**, so generated accompaniment
can lose high-frequency detail. Processing time and memory use depend on the
browser, device, and recording length; start with a short file.

The sample library preserves all five full recordings as aligned, stereo
192 kbps Ogg Opus pairs, about **41.02 MiB** of audio in total. Two examples are
explicitly labelled AI-generated. The sample
accompaniments were prepared in advance with Spleeter; they are not browser
performance benchmarks. Playback requires a browser with Ogg Opus support.

## Development

Use a recent Node.js LTS release. From this package directory:

```powershell
npm ci
npm run copy-runtime
npm run build
```

Run `npm test` for the DSP/WAV and browser-interface checks. The browser checks
use an installed Microsoft Edge. Real-inference and native-reference probes are
development checks requiring the ignored local fixtures; they are not published
as sample assets.

For development, run `npm run dev`. For a built-site preview, run
`npm run preview`. Open the URL printed by Vite with the `/karaoke-maker/` base.
Do not open `index.html` directly as a local file.

The GitHub Pages base is **`/karaoke-maker/`**. Deploy the contents of `dist`
to the site's static host; no server-side processing is needed. Keep the
`models`, `ort`, `samples`, and `licenses` folders in the deployed output.
Changing the deployment subpath requires updating the Vite base consistently.

`public/samples/manifest.json` contains the five paired sample entries.
Its audio URLs are relative to the site base. `src/models.json` records the
distributed models and their hashes. Keep personal recordings, uncompressed
source audio, development scratch files, and locally generated user results
out of the published site.

## Measured browser validation

The CPU/WASM implementation was compared with the same-model native reference,
not just checked for successful file creation. On the development Windows/Edge
machine, with GPU disabled and one WASM thread:

| Input | Browser separation | Normalized RMS error vs native |
| --- | --- | --- |
| 15-second real-song excerpt | 2.97 seconds | 0.00879% |
| Real-audio stress input one sample below ten minutes | 76.78 seconds | 0.00722% |

Both results preserved the exact stereo frame count. The longer run completed
with an observed Edge process-tree peak working set of about 1.37 GiB, including
development/probe overhead. Spectral scratch buffers stayed fixed at about
12.16 MiB; waveform storage grows with the song length. These measurements are
not minimum hardware requirements or a speed promise for other devices. They
also do not establish subjective vocal-removal quality.

## Rights and credits

See [third-party notices](THIRD-PARTY-NOTICES.md) for model, runtime, DSP, and
sample rights, including complete bundled license texts. The deployed copy is
`licenses/THIRD-PARTY-NOTICES.txt`. U.S. public-domain labels are not claims of
public-domain status worldwide; the source links give each recording's basis.
