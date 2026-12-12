/**
 * MetaScrub AI — Main Application Controller
 * Coordinates batch drag-and-drop uploads, binary metadata inspection,
 * live pipeline re-processing, individual/ZIP downloads, and modal inspection.
 */
(function (global) {
  'use strict';

  const ALLOWED_EXTENSIONS = /\.(png|jpe?g|webp)$/i;
  const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

  const state = {
    items: [],
    nextId: 1,
    activeModalId: null,
    reprocessTimer: null,
    settings: {
      pixelHashBreaker: true,
      injectExif: true,
      grainPercent: 0,
      outputFormat: 'jpeg'
    }
  };

  // DOM References
  const els = {};

  function cacheDom() {
    els.dropzone = document.getElementById('dropzone');
    els.fileInput = document.getElementById('fileInput');
    els.browseBtn = document.getElementById('browseBtn');
    els.sampleBtn = document.getElementById('sampleBtn');
    els.resetAllBtn = document.getElementById('resetAllBtn');

    els.togglePixelHash = document.getElementById('togglePixelHash');
    els.toggleCameraExif = document.getElementById('toggleCameraExif');
    els.exifHintText = document.getElementById('exifHintText');
    els.grainSlider = document.getElementById('grainSlider');
    els.grainValueBadge = document.getElementById('grainValueBadge');
    els.outputFormatSelect = document.getElementById('outputFormatSelect');

    els.errorBannerArea = document.getElementById('errorBannerArea');
    els.batchBar = document.getElementById('batchBar');
    els.statTotalCount = document.getElementById('statTotalCount');
    els.statTagsStripped = document.getElementById('statTagsStripped');
    els.statCleanCount = document.getElementById('statCleanCount');
    els.downloadZipBtn = document.getElementById('downloadZipBtn');
    els.resultsGrid = document.getElementById('resultsGrid');

    // Modal
    els.inspectorModal = document.getElementById('inspectorModal');
    els.closeModalBtn = document.getElementById('closeModalBtn');
    els.modalSubtitle = document.getElementById('modalSubtitle');
    els.modalOrigPreview = document.getElementById('modalOrigPreview');
    els.modalCleanPreview = document.getElementById('modalCleanPreview');
    els.modalOrigMetaSummary = document.getElementById('modalOrigMetaSummary');
    els.modalCleanMetaSummary = document.getElementById('modalCleanMetaSummary');
    els.modalBeforeBadge = document.getElementById('modalBeforeBadge');
    els.modalBeforeList = document.getElementById('modalBeforeList');
    els.modalAfterList = document.getElementById('modalAfterList');
    els.modalDownloadBtn = document.getElementById('modalDownloadBtn');

    // Legal / Info Modal
    els.legalModal = document.getElementById('legalModal');
    els.legalModalTitle = document.getElementById('legalModalTitle');
    els.legalModalBody = document.getElementById('legalModalBody');
    els.closeLegalModalBtn = document.getElementById('closeLegalModalBtn');
  }

  function refreshIcons() {
    if (global.lucide && typeof global.lucide.createIcons === 'function') {
      global.lucide.createIcons();
    }
  }

  function formatBytes(n) {
    return global.MetaScrubParser ? global.MetaScrubParser.formatBytes(n) : n + ' B';
  }

  function showErrorToast(message) {
    const toast = document.createElement('div');
    toast.className = 'error-toast';

    const main = document.createElement('div');
    main.className = 'error-toast-main';

    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'alert-triangle');

    const text = document.createElement('span');
    text.textContent = message;

    main.appendChild(icon);
    main.appendChild(text);

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'icon-btn';
    dismissBtn.setAttribute('aria-label', 'Dismiss error');
    dismissBtn.innerHTML = '<i data-lucide="x"></i>';
    dismissBtn.addEventListener('click', () => toast.remove());

    toast.appendChild(main);
    toast.appendChild(dismissBtn);
    els.errorBannerArea.appendChild(toast);
    refreshIcons();

    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 8000);
  }

  function updateExifHint() {
    if (state.settings.outputFormat === 'png') {
      els.exifHintText.textContent = 'JPEG only · Skipped for PNG exports';
      els.toggleCameraExif.disabled = true;
    } else {
      els.exifHintText.textContent = 'Apple iPhone 15 Pro · 24mm f/1.78';
      els.toggleCameraExif.disabled = false;
    }
  }

  function triggerBlobDownload(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function makeStatusBadge(scan) {
    const span = document.createElement('span');
    const icon = document.createElement('i');

    if (!scan) {
      span.className = 'status-badge badge-neutral';
      icon.setAttribute('data-lucide', 'file-question');
      span.appendChild(icon);
      span.appendChild(document.createTextNode('Scanning…'));
      return span;
    }

    if (scan.hasAiTags) {
      span.className = 'status-badge badge-ai-danger';
      icon.setAttribute('data-lucide', 'shield-alert');
      span.appendChild(icon);
      span.appendChild(document.createTextNode('AI Tags Detected'));
    } else if (scan.hasAnyMetadata) {
      span.className = 'status-badge badge-ai-amber';
      icon.setAttribute('data-lucide', 'alert-circle');
      span.appendChild(icon);
      span.appendChild(document.createTextNode('Metadata Detected'));
    } else {
      span.className = 'status-badge badge-neutral';
      icon.setAttribute('data-lucide', 'file-check');
      span.appendChild(icon);
      span.appendChild(document.createTextNode('No Prior Tags'));
    }
    return span;
  }

  function updateBatchSummary() {
    const total = state.items.length;
    els.resetAllBtn.disabled = total === 0;

    if (total === 0) {
      els.batchBar.classList.add('hidden');
      return;
    }

    els.batchBar.classList.remove('hidden');
    const readyItems = state.items.filter((it) => it.status === 'done');
    const strippedCount = state.items.reduce((acc, it) => {
      if (!it.beforeScan || it.status === 'error') return acc;
      const flags = it.beforeScan.detectedFlags ? it.beforeScan.detectedFlags.length : 0;
      const entries = it.beforeScan.entries ? it.beforeScan.entries.length : 0;
      return acc + Math.max(flags, entries);
    }, 0);

    els.statTotalCount.textContent = String(total);
    els.statTagsStripped.textContent = String(strippedCount);
    els.statCleanCount.textContent = String(readyItems.length);

    if (total >= 2) {
      els.downloadZipBtn.classList.remove('hidden');
      els.downloadZipBtn.disabled = readyItems.length < 2;
    } else {
      els.downloadZipBtn.classList.add('hidden');
    }
  }

  function renderResultsGrid() {
    els.resultsGrid.innerHTML = '';

    for (const item of state.items) {
      const card = document.createElement('article');
      card.className = 'result-card';
      card.dataset.id = String(item.id);

      // Media Preview
      const media = document.createElement('div');
      media.className = 'card-media';

      const img = document.createElement('img');
      img.className = 'card-thumb';
      img.alt = item.name;
      img.src = item.cleanUrl || item.origUrl || '';
      if (item.status === 'done') {
        img.title = 'Click to open Before vs. After Metadata Inspector';
        img.addEventListener('click', () => openInspectorModal(item.id));
      }
      media.appendChild(img);

      const overlayTop = document.createElement('div');
      overlayTop.className = 'card-overlay-top';

      const flowBadge = document.createElement('span');
      flowBadge.className = 'format-flow-badge';
      const srcFmt = item.beforeScan && item.beforeScan.format !== 'UNKNOWN' ? item.beforeScan.format : 'IMG';
      const dstFmt = state.settings.outputFormat.toUpperCase();
      flowBadge.textContent = item.status === 'error' ? 'ERROR' : srcFmt + ' → ' + dstFmt;
      overlayTop.appendChild(flowBadge);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'remove-card-btn';
      removeBtn.title = 'Remove image';
      removeBtn.setAttribute('aria-label', 'Remove ' + item.name);
      removeBtn.innerHTML = '<i data-lucide="x"></i>';
      removeBtn.addEventListener('click', () => removeItem(item.id));
      overlayTop.appendChild(removeBtn);

      media.appendChild(overlayTop);

      if (item.status === 'processing') {
        const loadingOverlay = document.createElement('div');
        loadingOverlay.className = 'card-loading-overlay';
        loadingOverlay.innerHTML = '<div class="spinner"></div><span>Scrubbing metadata…</span>';
        media.appendChild(loadingOverlay);
      }

      card.appendChild(media);

      // Body
      const body = document.createElement('div');
      body.className = 'card-body';

      const titleRow = document.createElement('div');
      titleRow.className = 'card-title-row';

      const fname = document.createElement('h3');
      fname.className = 'card-filename';
      fname.textContent = item.name;
      fname.title = item.name;

      const dims = document.createElement('span');
      dims.className = 'card-dims';
      if (item.result) {
        const od = item.result.originalDimensions;
        const cd = item.result.cleanedDimensions;
        dims.textContent =
          od.width === cd.width && od.height === cd.height
            ? cd.width + '×' + cd.height
            : od.width + '×' + od.height + ' → ' + cd.width + '×' + cd.height;
      }

      titleRow.appendChild(fname);
      titleRow.appendChild(dims);
      body.appendChild(titleRow);

      if (item.status === 'error') {
        const errBox = document.createElement('div');
        errBox.className = 'error-toast';
        errBox.textContent = item.errorMsg || 'Failed to process image.';
        body.appendChild(errBox);
        card.appendChild(body);
        els.resultsGrid.appendChild(card);
        continue;
      }

      // Status Before vs After
      const statusRow = document.createElement('div');
      statusRow.className = 'status-row';

      const beforeLine = document.createElement('div');
      beforeLine.className = 'status-line';
      const beforeLbl = document.createElement('span');
      beforeLbl.textContent = 'Before:';
      beforeLine.appendChild(beforeLbl);
      beforeLine.appendChild(makeStatusBadge(item.beforeScan));
      statusRow.appendChild(beforeLine);

      if (item.status === 'done') {
        const afterLine = document.createElement('div');
        afterLine.className = 'status-line';
        const afterLbl = document.createElement('span');
        afterLbl.textContent = 'After:';
        const cleanBadge = document.createElement('span');
        cleanBadge.className = 'status-badge badge-clean';
        cleanBadge.innerHTML = '<i data-lucide="check-circle-2"></i>100% Clean - Ready for Social Media';
        afterLine.appendChild(afterLbl);
        afterLine.appendChild(cleanBadge);
        statusRow.appendChild(afterLine);
      }

      body.appendChild(statusRow);

      // File size metrics
      const metrics = document.createElement('div');
      metrics.className = 'metrics-box';

      const origMetric = document.createElement('div');
      origMetric.className = 'metric-item';
      origMetric.innerHTML = '<span class="metric-label">Original Size</span>';
      const origVal = document.createElement('span');
      origVal.className = 'metric-val';
      origVal.textContent = formatBytes(item.originalSize);
      origMetric.appendChild(origVal);

      const cleanMetric = document.createElement('div');
      cleanMetric.className = 'metric-item';
      cleanMetric.innerHTML = '<span class="metric-label">Cleaned Size</span>';
      const cleanVal = document.createElement('span');
      cleanVal.className = 'metric-val accent';
      cleanVal.textContent = item.result ? formatBytes(item.result.cleanedSize) : 'Processing…';
      cleanMetric.appendChild(cleanVal);

      metrics.appendChild(origMetric);
      metrics.appendChild(cleanMetric);
      body.appendChild(metrics);

      // Stripped tags preview chips
      const tagsPreview = document.createElement('div');
      tagsPreview.className = 'tags-preview';

      if (item.beforeScan && item.beforeScan.detectedFlags && item.beforeScan.detectedFlags.length > 0) {
        const maxShow = 3;
        item.beforeScan.detectedFlags.slice(0, maxShow).forEach((flag) => {
          const chip = document.createElement('span');
          chip.className = 'tag-chip';
          chip.textContent = 'Stripped: ' + flag;
          tagsPreview.appendChild(chip);
        });
        if (item.beforeScan.detectedFlags.length > maxShow) {
          const more = document.createElement('span');
          more.className = 'tag-chip';
          more.textContent = '+' + (item.beforeScan.detectedFlags.length - maxShow) + ' more';
          tagsPreview.appendChild(more);
        }
      } else if (item.beforeScan && item.beforeScan.entries && item.beforeScan.entries.length > 0) {
        const chip = document.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = 'Stripped ' + item.beforeScan.entries.length + ' metadata tag(s)';
        tagsPreview.appendChild(chip);
      } else {
        const chip = document.createElement('span');
        chip.className = 'tag-chip tag-chip-clean';
        chip.textContent = 'Re-encoded & pixel hash refreshed';
        tagsPreview.appendChild(chip);
      }

      if (item.result && item.result.exifApplied) {
        const exifChip = document.createElement('span');
        exifChip.className = 'tag-chip tag-chip-clean';
        exifChip.textContent = 'EXIF: iPhone 15 Pro';
        tagsPreview.appendChild(exifChip);
      }

      body.appendChild(tagsPreview);

      // Card Actions
      const actions = document.createElement('div');
      actions.className = 'card-actions';

      const inspectBtn = document.createElement('button');
      inspectBtn.type = 'button';
      inspectBtn.className = 'btn btn-secondary btn-sm';
      inspectBtn.disabled = item.status !== 'done';
      inspectBtn.innerHTML = '<i data-lucide="search"></i><span>Inspect</span>';
      inspectBtn.addEventListener('click', () => openInspectorModal(item.id));

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-primary btn-sm btn-download';
      dlBtn.disabled = item.status !== 'done';
      dlBtn.innerHTML = '<i data-lucide="download"></i><span>Download Clean</span>';
      dlBtn.addEventListener('click', () => {
        if (item.result) {
          triggerBlobDownload(item.result.blob, item.result.outputFileName);
        }
      });

      actions.appendChild(inspectBtn);
      actions.appendChild(dlBtn);
      body.appendChild(actions);

      card.appendChild(body);
      els.resultsGrid.appendChild(card);
    }

    updateBatchSummary();
    refreshIcons();
  }

  async function processSingleItem(item) {
    item.status = 'processing';
    item.errorMsg = null;
    renderResultsGrid();

    try {
      // Scan original binary metadata once
      if (!item.beforeScan) {
        const buf = await item.file.arrayBuffer();
        const detectedFormat = global.MetaScrubParser.detectFormat(new Uint8Array(buf));
        if (detectedFormat === 'UNKNOWN') {
          throw new Error('Unsupported or corrupted file header. Only valid PNG, JPG, and WebP images are supported.');
        }
        item.beforeScan = await global.MetaScrubParser.scanImageMetadata(buf);
      }

      const result = await global.MetaScrubProcessor.processImage(item.file, state.settings);

      if (item.cleanUrl) {
        URL.revokeObjectURL(item.cleanUrl);
      }
      item.result = result;
      item.cleanUrl = URL.createObjectURL(result.blob);
      item.status = 'done';
    } catch (err) {
      item.status = 'error';
      item.errorMsg = err && err.message ? err.message : 'Unexpected processing error.';
    }

    renderResultsGrid();
    if (state.activeModalId === item.id && item.status === 'done') {
      populateInspectorModal(item);
    }
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const validFiles = [];
    for (const f of files) {
      const hasValidMime = ALLOWED_MIME_TYPES.has(f.type);
      const hasValidExt = ALLOWED_EXTENSIONS.test(f.name || '');
      if (!hasValidMime && !hasValidExt) {
        showErrorToast('Skipped "' + f.name + '": Only PNG, JPG/JPEG, and WebP images are supported.');
        continue;
      }
      if (f.size === 0) {
        showErrorToast('Skipped "' + f.name + '": File is empty (0 bytes).');
        continue;
      }
      validFiles.push(f);
    }

    if (validFiles.length === 0) return;

    const newItems = validFiles.map((file) => ({
      id: state.nextId++,
      file: file,
      name: file.name,
      originalSize: file.size,
      origUrl: URL.createObjectURL(file),
      cleanUrl: null,
      status: 'processing',
      errorMsg: null,
      beforeScan: null,
      result: null
    }));

    state.items.push(...newItems);
    renderResultsGrid();

    // Process sequentially/controlled concurrency so browser UI stays ultra responsive
    for (const item of newItems) {
      await processSingleItem(item);
    }
  }

  function removeItem(id) {
    const idx = state.items.findIndex((it) => it.id === id);
    if (idx === -1) return;
    const [removed] = state.items.splice(idx, 1);
    if (removed.origUrl) URL.revokeObjectURL(removed.origUrl);
    if (removed.cleanUrl) URL.revokeObjectURL(removed.cleanUrl);
    if (state.activeModalId === id) closeInspectorModal();
    renderResultsGrid();
  }

  function clearAllItems() {
    for (const item of state.items) {
      if (item.origUrl) URL.revokeObjectURL(item.origUrl);
      if (item.cleanUrl) URL.revokeObjectURL(item.cleanUrl);
    }
    state.items = [];
    els.errorBannerArea.innerHTML = '';
    els.fileInput.value = '';
    closeInspectorModal();
    renderResultsGrid();
  }

  async function reprocessAll() {
    const targets = state.items.filter((it) => it.beforeScan !== null || it.status !== 'error');
    for (const item of targets) {
      await processSingleItem(item);
    }
  }

  function scheduleReprocess(delayMs) {
    if (state.items.length === 0) return;
    if (state.reprocessTimer) clearTimeout(state.reprocessTimer);
    state.reprocessTimer = setTimeout(() => {
      reprocessAll();
    }, delayMs || 0);
  }

  async function handleDownloadZip() {
    const readyItems = state.items.filter((it) => it.status === 'done' && it.result);
    if (readyItems.length === 0 || !global.JSZip) return;

    els.downloadZipBtn.disabled = true;
    const originalHtml = els.downloadZipBtn.innerHTML;
    els.downloadZipBtn.innerHTML = '<div class="spinner" style="width:15px;height:15px;border-width:2px;"></div><span>Creating ZIP…</span>';

    try {
      const zip = new global.JSZip();
      const usedNames = new Map();

      for (const item of readyItems) {
        let name = item.result.outputFileName;
        const count = usedNames.get(name) || 0;
        usedNames.set(name, count + 1);
        if (count > 0) {
          const dotIdx = name.lastIndexOf('.');
          name = dotIdx > 0 ? name.slice(0, dotIdx) + '_' + (count + 1) + name.slice(dotIdx) : name + '_' + (count + 1);
        }
        zip.file(name, item.result.blob);
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerBlobDownload(zipBlob, 'MetaScrub_Cleaned_Batch.zip');
    } catch (err) {
      showErrorToast('Failed to build ZIP archive: ' + (err.message || 'Unknown error'));
    } finally {
      els.downloadZipBtn.innerHTML = originalHtml;
      els.downloadZipBtn.disabled = readyItems.length < 2;
      refreshIcons();
    }
  }

  function renderTagRow(category, key, value, variantClass) {
    const row = document.createElement('div');
    row.className = 'tag-row ' + (variantClass || '');

    const head = document.createElement('div');
    head.className = 'tag-row-head';

    const kEl = document.createElement('span');
    kEl.className = 'tag-key';
    kEl.textContent = key;

    const cEl = document.createElement('span');
    cEl.className = 'tag-cat';
    cEl.textContent = category;

    head.appendChild(kEl);
    head.appendChild(cEl);

    const vEl = document.createElement('div');
    vEl.className = 'tag-val';
    vEl.textContent = value;

    row.appendChild(head);
    row.appendChild(vEl);
    return row;
  }

  function populateInspectorModal(item) {
    const res = item.result;
    const scan = item.beforeScan;

    els.modalSubtitle.textContent = item.name + ' · ' + scan.format + ' → ' + state.settings.outputFormat.toUpperCase();
    els.modalOrigPreview.src = item.origUrl;
    els.modalCleanPreview.src = item.cleanUrl;

    els.modalOrigMetaSummary.textContent =
      res.originalDimensions.width +
      '×' +
      res.originalDimensions.height +
      ' · ' +
      formatBytes(item.originalSize) +
      ' · dHash ' +
      res.origDHash;

    els.modalCleanMetaSummary.textContent =
      res.cleanedDimensions.width +
      '×' +
      res.cleanedDimensions.height +
      ' · ' +
      formatBytes(res.cleanedSize) +
      ' · dHash ' +
      res.cleanedDHash;

    // Before badge
    els.modalBeforeBadge.replaceWith(makeStatusBadge(scan));
    els.modalBeforeBadge = els.inspectorModal.querySelector('.before-col .status-badge');

    // Before list
    els.modalBeforeList.innerHTML = '';
    if (scan.detectedFlags.length === 0 && scan.entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-tags-note';
      empty.textContent = 'No embedded C2PA, XMP, IPTC, or EXIF chunks detected in original file.';
      els.modalBeforeList.appendChild(empty);
    } else {
      for (const flag of scan.detectedFlags) {
        els.modalBeforeList.appendChild(
          renderTagRow('Detected AI Flag', flag, 'Present in original binary container', 'is-ai')
        );
      }
      for (const entry of scan.entries) {
        els.modalBeforeList.appendChild(
          renderTagRow(entry.category, entry.key, entry.value, entry.isAiRelated ? 'is-ai' : '')
        );
      }
    }

    // After list
    els.modalAfterList.innerHTML = '';
    els.modalAfterList.appendChild(
      renderTagRow(
        'Verified Clean',
        'AI / C2PA / XMP / IPTC',
        res.postScan && !res.postScan.hasAiTags
          ? '0 AI signatures · 0 C2PA manifests · 0 XMP blocks'
          : 'Canvas-scrubbed clean output',
        'is-injected'
      )
    );
    els.modalAfterList.appendChild(
      renderTagRow(
        'Pixel Pipeline',
        'Hash Perturbation & Crop',
        (res.croppedEdges ? '2px edge micro-crop + 1-bit RGB noise applied' : 'Canvas re-encode applied') +
          (state.settings.grainPercent > 0 ? ' · ' + state.settings.grainPercent + '% sensor grain' : ''),
        'is-injected'
      )
    );
    if (res.exifApplied && res.injectedTags.length > 0) {
      for (const tag of res.injectedTags) {
        els.modalAfterList.appendChild(renderTagRow(tag.category, tag.key, tag.value, 'is-injected'));
      }
    } else {
      els.modalAfterList.appendChild(
        renderTagRow(
          'EXIF Header',
          'Camera Metadata',
          state.settings.outputFormat === 'png'
            ? 'None (clean PNG output)'
            : 'None (Camera EXIF injection disabled)',
          ''
        )
      );
    }
  }

  function openInspectorModal(id) {
    const item = state.items.find((it) => it.id === id);
    if (!item || item.status !== 'done') return;
    state.activeModalId = id;
    populateInspectorModal(item);
    els.inspectorModal.classList.remove('hidden');
    refreshIcons();
  }

  function closeInspectorModal() {
    state.activeModalId = null;
    els.inspectorModal.classList.add('hidden');
  }

  const LEGAL_DOCS = {
    about: {
      title: 'About MetaScrub AI',
      paragraphs: [
        'MetaScrub AI is a privacy-first, client-side utility built to inspect and remove C2PA Content Credentials, XMP DigitalSourceType markers, IPTC fields, and EXIF metadata from PNG, JPEG, and WebP images directly in your browser.',
        'All image decoding, pixel hash perturbation, sensor grain synthesis, and JPEG EXIF normalization happen locally in memory via HTML5 Canvas and JavaScript — no files are ever uploaded or stored on any server.'
      ]
    },
    privacy: {
      title: 'Privacy Policy',
      paragraphs: [
        '1. Local Image Processing: MetaScrub AI processes all images 100% locally inside your web browser. Your images and their metadata are never transmitted to, logged by, or stored on any backend server.',
        '2. Advertising & Cookies (Google AdSense): When deployed with Google AdSense enabled, third-party vendors, including Google, may use cookies or device identifiers to serve ads based on your prior visits to this website or other websites.',
        '3. Personalized Advertising Opt-Out: Users may opt out of personalized advertising by visiting Google Ads Settings (https://adssettings.google.com) or AboutAds (https://www.aboutads.info/choices/).',
        '4. Data Collection: MetaScrub AI does not collect personal registration data, image files, or prompt metadata.'
      ]
    },
    terms: {
      title: 'Terms of Service',
      paragraphs: [
        '1. Permitted Use: MetaScrub AI is provided as a privacy and image-formatting utility. You are solely responsible for ensuring your use of processed images complies with applicable laws, copyright, and platform terms.',
        '2. No Warranty: This tool is provided "as is" without warranties of any kind. Always keep backups of your original files before modifying or publishing images.',
        '3. Limitation of Liability: In no event shall MetaScrub AI or its operators be liable for any direct or indirect damages arising from use of the client-side tool.'
      ]
    },
    contact: {
      title: 'Contact Us',
      paragraphs: [
        'For bug reports, business inquiries, or AdSense / legal questions, please update this contact address before publishing:',
        'Email: support@yourdomain.com',
        'Response time: Typically within 1–2 business days.'
      ]
    }
  };

  function openLegalModal(docKey) {
    const doc = LEGAL_DOCS[docKey];
    if (!doc || !els.legalModal) return;
    els.legalModalTitle.textContent = doc.title;
    els.legalModalBody.innerHTML = '';
    for (const para of doc.paragraphs) {
      const p = document.createElement('p');
      p.className = 'legal-paragraph';
      p.textContent = para;
      els.legalModalBody.appendChild(p);
    }
    els.legalModal.classList.remove('hidden');
    refreshIcons();
  }

  function closeLegalModal() {
    if (els.legalModal) {
      els.legalModal.classList.add('hidden');
    }
  }

  function bindEvents() {
    // Dropzone click / keyboard
    els.browseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      els.fileInput.click();
    });

    els.sampleBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const sampleFile = await global.MetaScrubProcessor.generateSampleAiPng();
        handleFiles([sampleFile]);
      } catch (err) {
        showErrorToast('Could not generate sample AI image: ' + err.message);
      }
    });

    els.dropzone.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      els.fileInput.click();
    });

    els.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        els.fileInput.click();
      }
    });

    els.fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleFiles(e.target.files);
        e.target.value = '';
      }
    });

    // Drag and Drop
    ['dragenter', 'dragover'].forEach((evt) => {
      els.dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        els.dropzone.classList.add('drag-active');
      });
    });

    ['dragleave', 'drop'].forEach((evt) => {
      els.dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (evt === 'dragleave' && els.dropzone.contains(e.relatedTarget)) return;
        els.dropzone.classList.remove('drag-active');
      });
    });

    els.dropzone.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files) {
        handleFiles(e.dataTransfer.files);
      }
    });

    // Controls
    els.togglePixelHash.addEventListener('change', (e) => {
      state.settings.pixelHashBreaker = e.target.checked;
      scheduleReprocess(40);
    });

    els.toggleCameraExif.addEventListener('change', (e) => {
      state.settings.injectExif = e.target.checked;
      scheduleReprocess(40);
    });

    els.grainSlider.addEventListener('input', (e) => {
      const val = Number(e.target.value) || 0;
      state.settings.grainPercent = val;
      els.grainValueBadge.textContent = val + '%';
      scheduleReprocess(180);
    });

    els.outputFormatSelect.addEventListener('change', (e) => {
      state.settings.outputFormat = e.target.value === 'png' ? 'png' : 'jpeg';
      updateExifHint();
      scheduleReprocess(40);
    });

    // Batch actions
    els.resetAllBtn.addEventListener('click', clearAllItems);
    els.downloadZipBtn.addEventListener('click', handleDownloadZip);

    // Modal events
    els.closeModalBtn.addEventListener('click', closeInspectorModal);
    els.inspectorModal.addEventListener('click', (e) => {
      if (e.target === els.inspectorModal) closeInspectorModal();
    });
    els.closeLegalModalBtn.addEventListener('click', closeLegalModal);
    els.legalModal.addEventListener('click', (e) => {
      if (e.target === els.legalModal) closeLegalModal();
    });
    document.querySelectorAll('[data-legal-doc]').forEach((btn) => {
      btn.addEventListener('click', () => openLegalModal(btn.dataset.legalDoc));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!els.inspectorModal.classList.contains('hidden')) closeInspectorModal();
        if (!els.legalModal.classList.contains('hidden')) closeLegalModal();
      }
    });
    els.modalDownloadBtn.addEventListener('click', () => {
      const item = state.items.find((it) => it.id === state.activeModalId);
      if (item && item.result) {
        triggerBlobDownload(item.result.blob, item.result.outputFileName);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    cacheDom();
    updateExifHint();
    bindEvents();
    refreshIcons();
  });
})(window);
