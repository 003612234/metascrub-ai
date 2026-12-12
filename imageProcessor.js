/**
 * MetaScrub AI — Client-Side Canvas Scrubber & Anti-Detection Pipeline
 * Performs 100% local HTML5 Canvas re-encoding, 2px edge micro-crop,
 * imperceptible 1-bit RGB pixel perturbation, organic CMOS sensor grain,
 * and optional iPhone camera EXIF injection.
 */
(function (global) {
  'use strict';

  /**
   * Fast xorshift32 PRNG for high-throughput pixel perturbation & sensor grain.
   */
  function createPrng(seed) {
    let s = (seed >>> 0) || 0x9e3779b9;
    return function next() {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      return (s >>> 0) / 4294967296;
    };
  }

  function clampByte(v) {
    return v < 0 ? 0 : v > 255 ? 255 : v;
  }

  function sanitizeBaseName(fileName) {
    const stripped = String(fileName || 'image').replace(/\.[^/.]+$/, '');
    const safe = stripped.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
    return safe || 'cleaned_image';
  }

  async function decodeImageFile(file) {
    // Prefer createImageBitmap when available (fast, respects EXIF orientation)
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            if (typeof bitmap.close === 'function') bitmap.close();
          }
        };
      } catch (_err) {
        // Fallback to HTMLImageElement below
      }
    }

    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          cleanup: () => URL.revokeObjectURL(url)
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Unable to decode image. File may be corrupted or unsupported.'));
      };
      img.src = url;
    });
  }

  function canvasToBlob(canvas, mimeType, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error('Canvas encoding failed to produce output image.'));
            return;
          }
          resolve(blob);
        },
        mimeType,
        quality
      );
    });
  }

  /**
   * Computes a lightweight 64-bit difference hash (dHash) over a 9x8 luma grid
   * so we can verify perceptual hash perturbation before vs after.
   */
  function computeQuickHash(source, srcX, srcY, srcW, srcH) {
    const c = document.createElement('canvas');
    c.width = 9;
    c.height = 8;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, 9, 8);
    const data = g.getImageData(0, 0, 9, 8).data;
    let hex = '';
    let nibble = 0;
    let bitCount = 0;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const i1 = (y * 9 + x) * 4;
        const i2 = (y * 9 + x + 1) * 4;
        const l1 = data[i1] * 0.299 + data[i1 + 1] * 0.587 + data[i1 + 2] * 0.114;
        const l2 = data[i2] * 0.299 + data[i2 + 1] * 0.587 + data[i2 + 2] * 0.114;
        nibble = (nibble << 1) | (l1 > l2 ? 1 : 0);
        bitCount++;
        if (bitCount === 4) {
          hex += nibble.toString(16);
          nibble = 0;
          bitCount = 0;
        }
      }
    }
    return hex;
  }

  /**
   * Processes a decoded image + original buffer through the MetaScrub cleaning pipeline.
   * @param {Object} params
   * @param {File} params.file
   * @param {Object} params.options { pixelHashBreaker, injectExif, grainPercent, outputFormat }
   */
  async function processImage(file, options) {
    const opts = Object.assign(
      {
        pixelHashBreaker: true,
        injectExif: true,
        grainPercent: 0,
        outputFormat: 'jpeg'
      },
      options || {}
    );

    const decoded = await decodeImageFile(file);
    try {
      const origW = decoded.width;
      const origH = decoded.height;
      if (!origW || !origH) {
        throw new Error('Image has invalid zero dimensions.');
      }

      const origDHash = computeQuickHash(decoded.source, 0, 0, origW, origH);

      // 1. 2px edge micro-crop when Pixel Hash Breaker is ON and image is large enough
      const applyCrop = Boolean(opts.pixelHashBreaker) && origW > 20 && origH > 20;
      const cropMargin = applyCrop ? 2 : 0;
      const targetW = origW - cropMargin * 2;
      const targetH = origH - cropMargin * 2;

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const isJpeg = opts.outputFormat === 'jpeg';
      if (isJpeg) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, targetW, targetH);
      }

      // Draw onto offscreen canvas to strip all container chunks & binary signatures
      ctx.drawImage(
        decoded.source,
        cropMargin,
        cropMargin,
        targetW,
        targetH,
        0,
        0,
        targetW,
        targetH
      );

      const grainPercent = Math.max(0, Math.min(15, Number(opts.grainPercent) || 0));

      // 2. Pixel perturbation & optional sensor grain
      if (opts.pixelHashBreaker || grainPercent > 0) {
        const imageData = ctx.getImageData(0, 0, targetW, targetH);
        const pixels = imageData.data;
        const rng = createPrng(Date.now() ^ (targetW * 73856093) ^ (targetH * 19349663));

        // 2a. Imperceptible 1-bit RGB pixel noise at random intervals (2 to 6 px)
        if (opts.pixelHashBreaker) {
          const totalPixels = targetW * targetH;
          let p = Math.floor(rng() * 3);
          while (p < totalPixels) {
            const idx = p * 4;
            if (pixels[idx + 3] > 0) {
              const channel = Math.floor(rng() * 3);
              const delta = rng() < 0.5 ? -1 : 1;
              pixels[idx + channel] = clampByte(pixels[idx + channel] + delta);
              // Occasionally flip a second channel by 1 bit
              if (rng() < 0.35) {
                const c2 = (channel + 1) % 3;
                pixels[idx + c2] = clampByte(pixels[idx + c2] + (rng() < 0.5 ? -1 : 1));
              }
            }
            p += 2 + Math.floor(rng() * 5);
          }
        }

        // 2b. Natural organic sensor grain (0% to 15%)
        if (grainPercent > 0) {
          const strength = grainPercent * 1.45;
          for (let idx = 0; idx < pixels.length; idx += 4) {
            if (pixels[idx + 3] === 0) continue;
            // Triangular distribution for realistic CMOS luminance grain + slight chroma jitter
            const lumaNoise = (rng() + rng() - 1) * strength;
            const cR = (rng() - 0.5) * strength * 0.25;
            const cG = (rng() - 0.5) * strength * 0.18;
            const cB = (rng() - 0.5) * strength * 0.28;
            pixels[idx] = clampByte(pixels[idx] + Math.round(lumaNoise + cR));
            pixels[idx + 1] = clampByte(pixels[idx + 1] + Math.round(lumaNoise + cG));
            pixels[idx + 2] = clampByte(pixels[idx + 2] + Math.round(lumaNoise + cB));
          }
        }

        ctx.putImageData(imageData, 0, 0);
      }

      const cleanedDHash = computeQuickHash(canvas, 0, 0, targetW, targetH);

      // 3. Re-encode via Canvas
      const mimeType = isJpeg ? 'image/jpeg' : 'image/png';
      const quality = isJpeg ? 0.94 : undefined;
      let finalBlob = await canvasToBlob(canvas, mimeType, quality);
      let injectedTags = [];
      let exifApplied = false;

      // 4. Optional Camera EXIF Injection (JPEG only)
      if (isJpeg && opts.injectExif && global.MetaScrubExif) {
        const exifResult = await global.MetaScrubExif.injectCameraExif(finalBlob, targetW, targetH);
        finalBlob = exifResult.blob;
        injectedTags = exifResult.injectedTags;
        exifApplied = true;
      }

      // 5. Verify post-clean binary metadata
      const cleanedBuffer = await finalBlob.arrayBuffer();
      const postScan = global.MetaScrubParser
        ? await global.MetaScrubParser.scanImageMetadata(cleanedBuffer)
        : null;

      const ext = isJpeg ? 'jpg' : 'png';
      const outputFileName = sanitizeBaseName(file.name) + '_clean.' + ext;

      return {
        blob: finalBlob,
        outputFileName: outputFileName,
        mimeType: mimeType,
        originalDimensions: { width: origW, height: origH },
        cleanedDimensions: { width: targetW, height: targetH },
        cleanedSize: finalBlob.size,
        exifApplied: exifApplied,
        injectedTags: injectedTags,
        postScan: postScan,
        origDHash: origDHash,
        cleanedDHash: cleanedDHash,
        croppedEdges: applyCrop
      };
    } finally {
      decoded.cleanup();
    }
  }

  /**
   * Generates a real synthetic AI-tagged PNG in-memory containing genuine
   * C2PA `caBX`, XMP `DigitalSourceType`, and `tEXt` Software/Prompt chunks
   * so users can test the full binary inspection & scrubbing pipeline immediately.
   */
  async function generateSampleAiPng() {
    const w = 800;
    const h = 600;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    // Render a sleek twilight landscape scene
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#0B132B');
    sky.addColorStop(0.55, '#1C2541');
    sky.addColorStop(1, '#3A506B');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // Glowing horizon sun/orb
    const orb = ctx.createRadialGradient(540, 250, 12, 540, 250, 180);
    orb.addColorStop(0, 'rgba(56, 189, 248, 0.95)');
    orb.addColorStop(0.35, 'rgba(56, 189, 248, 0.28)');
    orb.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.fillStyle = orb;
    ctx.fillRect(0, 0, w, h);

    // Mountain silhouettes
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, 390);
    ctx.lineTo(180, 290);
    ctx.lineTo(350, 370);
    ctx.lineTo(540, 240);
    ctx.lineTo(710, 355);
    ctx.lineTo(w, 310);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#070B14';
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, 460);
    ctx.lineTo(240, 380);
    ctx.lineTo(440, 445);
    ctx.lineTo(640, 370);
    ctx.lineTo(w, 430);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    const baseBlob = await canvasToBlob(canvas, 'image/png');
    const baseBytes = new Uint8Array(await baseBlob.arrayBuffer());

    // Build PNG chunks to inject right before IEND
    function crc32(buf) {
      let crc = 0xffffffff;
      for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
          crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
      }
      return (crc ^ 0xffffffff) >>> 0;
    }

    function makePngChunk(typeStr, dataBytes) {
      const len = dataBytes.length;
      const chunk = new Uint8Array(12 + len);
      chunk[0] = (len >>> 24) & 0xff;
      chunk[1] = (len >>> 16) & 0xff;
      chunk[2] = (len >>> 8) & 0xff;
      chunk[3] = len & 0xff;
      for (let i = 0; i < 4; i++) {
        chunk[4 + i] = typeStr.charCodeAt(i);
      }
      chunk.set(dataBytes, 8);
      const crcVal = crc32(chunk.subarray(4, 8 + len));
      chunk[8 + len] = (crcVal >>> 24) & 0xff;
      chunk[9 + len] = (crcVal >>> 16) & 0xff;
      chunk[10 + len] = (crcVal >>> 8) & 0xff;
      chunk[11 + len] = crcVal & 0xff;
      return chunk;
    }

    const enc = new TextEncoder();
    const xmpXml =
      '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description xmlns:iptcExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" ' +
      'xmlns:xmp="http://ns.adobe.com/xap/1.0/" ' +
      'xmp:CreatorTool="ChatGPT / DALL-E 3" ' +
      'iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>' +
      '</rdf:RDF></x:xmpmeta>';

    const cabxPayload = enc.encode('jumb\x00\x00\x00\x10c2pa.manifest\x00OpenAI\x00DALL-E\x00c2pa.actions\x00c2pa.created');
    const softPayload = enc.encode('Software\x00OpenAI ChatGPT Image Generator');
    const promptPayload = enc.encode('parameters\x00Cyberpunk twilight mountain horizon, volumetric sky glow, 8k');
    const xmpPayload = enc.encode('XML:com.adobe.xmp\x00\x00\x00\x00\x00' + xmpXml);

    const chunkCabx = makePngChunk('caBX', cabxPayload);
    const chunkSoft = makePngChunk('tEXt', softPayload);
    const chunkPrompt = makePngChunk('tEXt', promptPayload);
    const chunkXmp = makePngChunk('iTXt', xmpPayload);

    // Find IEND (last 12 bytes of standard PNG)
    const iendOffset = baseBytes.length - 12;
    const head = baseBytes.subarray(0, iendOffset);
    const tail = baseBytes.subarray(iendOffset);

    const totalLen = head.length + chunkCabx.length + chunkSoft.length + chunkPrompt.length + chunkXmp.length + tail.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const part of [head, chunkCabx, chunkSoft, chunkPrompt, chunkXmp, tail]) {
      out.set(part, pos);
      pos += part.length;
    }

    return new File([out], 'sample_ai_landscape.png', { type: 'image/png' });
  }

  global.MetaScrubProcessor = {
    processImage: processImage,
    generateSampleAiPng: generateSampleAiPng
  };
})(window);
