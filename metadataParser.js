/**
 * MetaScrub AI — Client-Side Binary Metadata Scanner
 * Parses PNG chunks, JPEG APP/COM segments, and WebP RIFF chunks in-memory
 * to detect C2PA Content Credentials, XMP DigitalSourceType, IPTC, EXIF, and AI generator tags.
 */
(function (global) {
  'use strict';

  const AI_SIGNATURE_RULES = [
    { regex: /\bc2pa\b|content\s*credentials|contentauth|urn:c2pa/i, label: 'C2PA Content Credentials', category: 'C2PA' },
    { regex: /\bjumb\b|jumbf/i, label: 'JUMBF / C2PA Container', category: 'C2PA' },
    { regex: /DigitalSourceType/i, label: 'XMP DigitalSourceType', category: 'XMP' },
    { regex: /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia|algorithmicallyEnhanced/i, label: 'IPTC Trained Algorithmic Media', category: 'IPTC/XMP' },
    { regex: /\bChatGPT\b|\bGPT-?4o\b/i, label: 'Generator: ChatGPT', category: 'AI Software' },
    { regex: /\bDALL[·\- ]?E\b|\bOpenAI\b/i, label: 'Generator: OpenAI / DALL-E', category: 'AI Software' },
    { regex: /\bMidjourney\b/i, label: 'Generator: Midjourney', category: 'AI Software' },
    { regex: /\bStable\s*Diffusion\b|\bAutomatic1111\b|\bA1111\b/i, label: 'Generator: Stable Diffusion', category: 'AI Software' },
    { regex: /\bComfyUI\b/i, label: 'Generator: ComfyUI', category: 'AI Software' },
    { regex: /\bInvokeAI\b/i, label: 'Generator: InvokeAI', category: 'AI Software' },
    { regex: /\bAdobe\s*Firefly\b|\bFirefly\b/i, label: 'Generator: Adobe Firefly', category: 'AI Software' },
    { regex: /\bImagen\b|\bGemini\b|\bSynthID\b/i, label: 'Generator: Google Gemini / Imagen', category: 'AI Software' },
    { regex: /\bIdeogram\b|\bLeonardo\.?ai\b|\bFlux\b|\bNovelAI\b|\bDreamStudio\b|\bSora\b|\bGrok\b/i, label: 'AI Model Signature', category: 'AI Software' }
  ];

  const textDecoderUtf8 = new TextDecoder('utf-8', { fatal: false });
  const textDecoderLatin1 = new TextDecoder('iso-8859-1', { fatal: false });

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    const kb = bytes / 1024;
    if (kb < 1024) return kb.toFixed(1) + ' KB';
    return (kb / 1024).toFixed(2) + ' MB';
  }

  function truncateValue(str, maxLen) {
    const clean = String(str || '').replace(/\0+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, maxLen) + '…';
  }

  function readUint32BE(bytes, offset) {
    return (
      ((bytes[offset] << 24) |
        (bytes[offset + 1] << 16) |
        (bytes[offset + 2] << 8) |
        bytes[offset + 3]) >>>
      0
    );
  }

  function readUint32LE(bytes, offset) {
    return (
      (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>>
      0
    );
  }

  function readUint16BE(bytes, offset) {
    return (bytes[offset] << 8) | bytes[offset + 1];
  }

  function bytesToAscii(bytes, start, end) {
    let out = '';
    for (let i = start; i < end; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }

  function bytesToBinaryString(bytes) {
    const chunkSize = 0x8000;
    let result = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
      result += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
    }
    return result;
  }

  function extractPrintableStrings(bytes, minLen) {
    const min = minLen || 4;
    const chunks = [];
    let current = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b >= 32 && b <= 126) {
        current += String.fromCharCode(b);
      } else {
        if (current.length >= min) chunks.push(current);
        current = '';
      }
    }
    if (current.length >= min) chunks.push(current);
    return chunks.join(' ');
  }

  async function inflateDeflate(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
      return null;
    }
    try {
      const ds = new DecompressionStream('deflate');
      const writer = ds.writable.getWriter();
      writer.write(compressedBytes);
      writer.close();
      const buffer = await new Response(ds.readable).arrayBuffer();
      return textDecoderUtf8.decode(new Uint8Array(buffer));
    } catch (_err) {
      return null;
    }
  }

  function detectFormat(bytes) {
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'PNG';
    }
    if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      return 'JPEG';
    }
    if (
      bytes.length >= 12 &&
      bytesToAscii(bytes, 0, 4) === 'RIFF' &&
      bytesToAscii(bytes, 8, 12) === 'WEBP'
    ) {
      return 'WEBP';
    }
    return 'UNKNOWN';
  }

  function extractXmpHighlights(xmlString, entries) {
    if (!xmlString) return;

    const patterns = [
      { key: 'XMP DigitalSourceType', regex: /DigitalSourceType\s*=\s*["']([^"']+)["']|<[^:>]*:DigitalSourceType[^>]*>([^<]+)</i, ai: true },
      { key: 'XMP CreatorTool', regex: /CreatorTool\s*=\s*["']([^"']+)["']|<xmp:CreatorTool[^>]*>([^<]+)</i, ai: false },
      { key: 'XMP Software', regex: /Software\s*=\s*["']([^"']+)["']|<tiff:Software[^>]*>([^<]+)</i, ai: false },
      { key: 'XMP Credit / Source', regex: /Credit\s*=\s*["']([^"']+)["']|<photoshop:Credit[^>]*>([^<]+)</i, ai: false },
      { key: 'XMP Description', regex: /<dc:description>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i, ai: false },
      { key: 'XMP CreateDate', regex: /CreateDate\s*=\s*["']([^"']+)["']|<xmp:CreateDate[^>]*>([^<]+)</i, ai: false }
    ];

    let matchedAny = false;
    for (const pat of patterns) {
      const m = xmlString.match(pat.regex);
      if (m) {
        const val = (m[1] || m[2] || '').trim();
        if (val) {
          matchedAny = true;
          entries.push({
            category: 'XMP',
            key: pat.key,
            value: truncateValue(val, 180),
            isAiRelated: pat.ai || isAiText(val)
          });
        }
      }
    }

    if (!matchedAny) {
      entries.push({
        category: 'XMP',
        key: 'XMP Packet',
        value: truncateValue(xmlString.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), 180),
        isAiRelated: isAiText(xmlString)
      });
    }
  }

  function parseExifWithPiexif(jpegBytes, entries) {
    if (!global.piexif) return;
    try {
      const binStr = bytesToBinaryString(jpegBytes);
      const exifObj = global.piexif.load(binStr);
      const tagMap = [
        { ifd: '0th', tag: global.piexif.ImageIFD.Make, name: 'Make' },
        { ifd: '0th', tag: global.piexif.ImageIFD.Model, name: 'Model' },
        { ifd: '0th', tag: global.piexif.ImageIFD.Software, name: 'Software' },
        { ifd: '0th', tag: global.piexif.ImageIFD.ImageDescription, name: 'ImageDescription' },
        { ifd: '0th', tag: global.piexif.ImageIFD.Artist, name: 'Artist' },
        { ifd: '0th', tag: global.piexif.ImageIFD.DateTime, name: 'DateTime' },
        { ifd: 'Exif', tag: global.piexif.ExifIFD.DateTimeOriginal, name: 'DateTimeOriginal' },
        { ifd: 'Exif', tag: global.piexif.ExifIFD.LensModel, name: 'LensModel' },
        { ifd: 'Exif', tag: global.piexif.ExifIFD.ISOSpeedRatings, name: 'ISO' },
        { ifd: 'Exif', tag: global.piexif.ExifIFD.FNumber, name: 'FNumber' },
        { ifd: 'Exif', tag: global.piexif.ExifIFD.ExposureTime, name: 'ExposureTime' },
        { ifd: 'Exif', tag: global.piexif.ExifIFD.UserComment, name: 'UserComment' }
      ];

      let found = false;
      for (const item of tagMap) {
        const group = exifObj[item.ifd];
        if (!group || group[item.tag] === undefined) continue;
        let val = group[item.tag];
        if (Array.isArray(val) && val.length === 2 && typeof val[0] === 'number' && typeof val[1] === 'number' && val[1] !== 0) {
          if (item.name === 'ExposureTime') {
            val = val[0] + '/' + val[1] + 's';
          } else if (item.name === 'FNumber') {
            val = 'f/' + (val[0] / val[1]).toFixed(2).replace(/\.00$/, '');
          } else {
            val = String(val[0] / val[1]);
          }
        } else if (typeof val !== 'string') {
          val = String(val);
        }
        val = val.replace(/^ASCII\0+|^UNICODE\0+/i, '').trim();
        if (!val) continue;
        found = true;
        entries.push({
          category: 'EXIF',
          key: item.name,
          value: truncateValue(val, 160),
          isAiRelated: isAiText(val) || item.name === 'UserComment' && /steps:|sampler:|prompt/i.test(val)
        });
      }
      if (!found && exifObj['0th'] && Object.keys(exifObj['0th']).length > 0) {
        entries.push({
          category: 'EXIF',
          key: 'EXIF Header',
          value: Object.keys(exifObj['0th']).length + ' IFD tags present',
          isAiRelated: false
        });
      }
    } catch (_err) {
      // Fallback handled by caller if needed
    }
  }

  function isAiText(text) {
    if (!text) return false;
    return AI_SIGNATURE_RULES.some((rule) => rule.regex.test(text));
  }

  async function scanPng(bytes, entries, rawCorpus) {
    let offset = 8;
    while (offset + 8 <= bytes.length) {
      const length = readUint32BE(bytes, offset);
      const type = bytesToAscii(bytes, offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd > bytes.length) break;

      const chunkData = bytes.subarray(dataStart, dataEnd);

      if (type === 'caBX') {
        const printable = extractPrintableStrings(chunkData, 4);
        rawCorpus.push('c2pa cabx ' + printable);
        entries.push({
          category: 'C2PA',
          key: 'PNG caBX Chunk',
          value: truncateValue(printable || 'Embedded C2PA JUMBF Manifest (' + formatBytes(length) + ')', 180),
          isAiRelated: true
        });
      } else if (type === 'tEXt') {
        const nullIdx = chunkData.indexOf(0);
        const key = nullIdx >= 0 ? textDecoderLatin1.decode(chunkData.subarray(0, nullIdx)) : 'tEXt';
        const val = nullIdx >= 0 ? textDecoderLatin1.decode(chunkData.subarray(nullIdx + 1)) : textDecoderLatin1.decode(chunkData);
        rawCorpus.push(key + ' ' + val);
        const isPromptKey = /^(parameters|prompt|workflow|comment|software|source|description)$/i.test(key);
        if (/xmp/i.test(key)) {
          extractXmpHighlights(val, entries);
        } else {
          entries.push({
            category: 'PNG Text',
            key: key,
            value: truncateValue(val, 180),
            isAiRelated: isAiText(key + ' ' + val) || (isPromptKey && /steps:|cfg scale:|sampler:|"class_type"|dall|chatgpt|midjourney/i.test(val))
          });
        }
      } else if (type === 'iTXt') {
        const null1 = chunkData.indexOf(0);
        if (null1 >= 0 && null1 + 3 <= chunkData.length) {
          const key = textDecoderUtf8.decode(chunkData.subarray(0, null1));
          const compFlag = chunkData[null1 + 1];
          let cursor = null1 + 3;
          const nullLang = chunkData.indexOf(0, cursor);
          cursor = nullLang >= 0 ? nullLang + 1 : cursor;
          const nullTrans = chunkData.indexOf(0, cursor);
          cursor = nullTrans >= 0 ? nullTrans + 1 : cursor;
          const payload = chunkData.subarray(cursor);
          let val = '';
          if (compFlag === 1) {
            val = (await inflateDeflate(payload)) || '[Compressed iTXt chunk]';
          } else {
            val = textDecoderUtf8.decode(payload);
          }
          rawCorpus.push(key + ' ' + val);
          if (/xml:com\.adobe\.xmp/i.test(key) || val.includes('<x:xmpmeta') || val.includes('DigitalSourceType')) {
            extractXmpHighlights(val, entries);
          } else {
            entries.push({
              category: 'PNG iTXt',
              key: key,
              value: truncateValue(val, 180),
              isAiRelated: isAiText(key + ' ' + val) || /^(parameters|prompt|workflow)$/i.test(key)
            });
          }
        }
      } else if (type === 'zTXt') {
        const null1 = chunkData.indexOf(0);
        if (null1 >= 0 && null1 + 2 <= chunkData.length) {
          const key = textDecoderLatin1.decode(chunkData.subarray(0, null1));
          const payload = chunkData.subarray(null1 + 2);
          const val = (await inflateDeflate(payload)) || '[Compressed zTXt chunk]';
          rawCorpus.push(key + ' ' + val);
          if (/xmp/i.test(key) || val.includes('<x:xmpmeta')) {
            extractXmpHighlights(val, entries);
          } else {
            entries.push({
              category: 'PNG zTXt',
              key: key,
              value: truncateValue(val, 180),
              isAiRelated: isAiText(key + ' ' + val) || /^(parameters|prompt|workflow)$/i.test(key)
            });
          }
        }
      } else if (type === 'eXIf') {
        rawCorpus.push(extractPrintableStrings(chunkData, 4));
        // Wrap raw TIFF bytes into synthetic minimal JPEG APP1 so piexifjs can decode it cleanly
        const exifHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
        const app1Len = chunkData.length + 8;
        exifHeader[4] = (app1Len >> 8) & 0xff;
        exifHeader[5] = app1Len & 0xff;
        const synthetic = new Uint8Array(exifHeader.length + chunkData.length + 2);
        synthetic.set(exifHeader, 0);
        synthetic.set(chunkData, exifHeader.length);
        synthetic[synthetic.length - 2] = 0xff;
        synthetic[synthetic.length - 1] = 0xd9;
        const beforeCount = entries.length;
        parseExifWithPiexif(synthetic, entries);
        if (entries.length === beforeCount) {
          entries.push({
            category: 'EXIF',
            key: 'PNG eXIf Chunk',
            value: formatBytes(length) + ' embedded EXIF block',
            isAiRelated: false
          });
        }
      } else if (type === 'tIME') {
        entries.push({
          category: 'Timestamp',
          key: 'PNG tIME Chunk',
          value: 'Embedded file modification timestamp',
          isAiRelated: false
        });
      }

      if (type === 'IEND') break;
      offset = dataEnd + 4; // skip 4-byte CRC
    }
  }

  function scanJpeg(bytes, entries, rawCorpus) {
    parseExifWithPiexif(bytes, entries);

    let offset = 2; // skip FF D8
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;

      const marker = bytes[offset];
      offset++;

      // EOI or SOS (image payload starts)
      if (marker === 0xd9 || marker === 0xda) break;
      // Standalone markers (RSTn, TEM)
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.length) break;

      const segLen = readUint16BE(bytes, offset);
      if (segLen < 2 || offset + segLen > bytes.length) break;

      const dataStart = offset + 2;
      const dataEnd = offset + segLen;
      const segData = bytes.subarray(dataStart, dataEnd);

      if (marker === 0xe1) {
        // APP1
        const head = bytesToAscii(segData, 0, Math.min(29, segData.length));
        if (head.startsWith('http://ns.adobe.com/xap/1.0/')) {
          const xmpText = textDecoderUtf8.decode(segData.subarray(29));
          rawCorpus.push(xmpText);
          extractXmpHighlights(xmpText, entries);
        } else if (head.startsWith('http://ns.adobe.com/xmp/extension/')) {
          const xmpExt = textDecoderUtf8.decode(segData);
          rawCorpus.push(xmpExt);
          entries.push({
            category: 'XMP',
            key: 'Extended XMP Segment',
            value: formatBytes(segData.length) + ' extended XMP payload',
            isAiRelated: isAiText(xmpExt)
          });
        } else if (head.startsWith('Exif\0\0')) {
          rawCorpus.push(extractPrintableStrings(segData, 4));
        }
      } else if (marker === 0xeb) {
        // APP11 — JUMBF / C2PA
        const printable = extractPrintableStrings(segData, 4);
        rawCorpus.push('c2pa jumb ' + printable);
        entries.push({
          category: 'C2PA',
          key: 'JPEG APP11 (JUMBF/C2PA)',
          value: truncateValue(printable || 'Embedded C2PA Content Credentials (' + formatBytes(segData.length) + ')', 180),
          isAiRelated: true
        });
      } else if (marker === 0xed) {
        // APP13 — IPTC / Photoshop
        const printable = extractPrintableStrings(segData, 4);
        rawCorpus.push('iptc ' + printable);
        entries.push({
          category: 'IPTC',
          key: 'JPEG APP13 (IPTC / 8BIM)',
          value: truncateValue(printable || formatBytes(segData.length) + ' IPTC block', 160),
          isAiRelated: isAiText(printable)
        });
      } else if (marker === 0xfe) {
        // COM — Comment
        const comment = textDecoderUtf8.decode(segData).trim();
        if (comment) {
          rawCorpus.push(comment);
          entries.push({
            category: 'Comment',
            key: 'JPEG COM Segment',
            value: truncateValue(comment, 180),
            isAiRelated: isAiText(comment) || /steps:|sampler:|prompt/i.test(comment)
          });
        }
      }

      offset = dataEnd;
    }
  }

  function scanWebp(bytes, entries, rawCorpus) {
    let offset = 12; // skip RIFF + size + WEBP
    while (offset + 8 <= bytes.length) {
      const fourcc = bytesToAscii(bytes, offset, offset + 4);
      const size = readUint32LE(bytes, offset + 4);
      const dataStart = offset + 8;
      const dataEnd = Math.min(bytes.length, dataStart + size);
      const chunkData = bytes.subarray(dataStart, dataEnd);

      if (fourcc === 'EXIF') {
        const printable = extractPrintableStrings(chunkData, 4);
        rawCorpus.push(printable);
        const beforeCount = entries.length;
        // WebP EXIF chunk may or may not have 'Exif\0\0' prefix
        const hasPrefix = bytesToAscii(chunkData, 0, Math.min(6, chunkData.length)) === 'Exif\0\0';
        const payload = hasPrefix ? chunkData.subarray(6) : chunkData;
        const exifHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x00, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
        const app1Len = payload.length + 8;
        exifHeader[4] = (app1Len >> 8) & 0xff;
        exifHeader[5] = app1Len & 0xff;
        const synthetic = new Uint8Array(exifHeader.length + payload.length + 2);
        synthetic.set(exifHeader, 0);
        synthetic.set(payload, exifHeader.length);
        synthetic[synthetic.length - 2] = 0xff;
        synthetic[synthetic.length - 1] = 0xd9;
        parseExifWithPiexif(synthetic, entries);
        if (entries.length === beforeCount) {
          entries.push({
            category: 'EXIF',
            key: 'WebP EXIF Chunk',
            value: formatBytes(size) + ' embedded EXIF metadata',
            isAiRelated: isAiText(printable)
          });
        }
      } else if (fourcc === 'XMP ') {
        const xmpText = textDecoderUtf8.decode(chunkData);
        rawCorpus.push(xmpText);
        extractXmpHighlights(xmpText, entries);
      } else if (fourcc === 'C2PA' || fourcc === 'JUMB') {
        const printable = extractPrintableStrings(chunkData, 4);
        rawCorpus.push('c2pa jumb ' + printable);
        entries.push({
          category: 'C2PA',
          key: 'WebP ' + fourcc + ' Chunk',
          value: truncateValue(printable || 'Embedded C2PA Manifest (' + formatBytes(size) + ')', 180),
          isAiRelated: true
        });
      }

      offset = dataEnd + (size % 2); // RIFF chunks are padded to even byte boundaries
    }
  }

  async function scanImageMetadata(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    const format = detectFormat(bytes);
    const entries = [];
    const rawCorpus = [];

    if (format === 'PNG') {
      await scanPng(bytes, entries, rawCorpus);
    } else if (format === 'JPEG') {
      scanJpeg(bytes, entries, rawCorpus);
    } else if (format === 'WEBP') {
      scanWebp(bytes, entries, rawCorpus);
    }

    // Build combined searchable corpus from parsed entries + raw metadata chunks
    const combinedText =
      rawCorpus.join(' ') +
      ' ' +
      entries.map((e) => e.key + ' ' + e.value).join(' ');

    const detectedFlags = [];
    const seenLabels = new Set();

    for (const rule of AI_SIGNATURE_RULES) {
      if (rule.regex.test(combinedText) && !seenLabels.has(rule.label)) {
        seenLabels.add(rule.label);
        detectedFlags.push(rule.label);
      }
    }

    // Also promote explicit AI-flagged entries (like Stable Diffusion "parameters" or ComfyUI "workflow")
    for (const entry of entries) {
      if (entry.isAiRelated) {
        if (/^(parameters|prompt|workflow)$/i.test(entry.key) && !seenLabels.has('Embedded AI Prompt / Workflow')) {
          seenLabels.add('Embedded AI Prompt / Workflow');
          detectedFlags.push('Embedded AI Prompt / Workflow');
        }
      }
    }

    const hasAiTags = detectedFlags.length > 0 || entries.some((e) => e.isAiRelated);
    const hasAnyMetadata = entries.length > 0 || hasAiTags;

    let statusLabel = 'Clean Source';
    if (hasAiTags) {
      statusLabel = 'AI Tags Detected';
    } else if (hasAnyMetadata) {
      statusLabel = 'Metadata Detected';
    }

    return {
      format: format,
      hasAiTags: hasAiTags,
      hasAnyMetadata: hasAnyMetadata,
      statusLabel: statusLabel,
      detectedFlags: detectedFlags,
      entries: entries
    };
  }

  global.MetaScrubParser = {
    scanImageMetadata: scanImageMetadata,
    formatBytes: formatBytes,
    detectFormat: detectFormat
  };
})(window);
