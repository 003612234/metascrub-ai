/**
 * MetaScrub AI — Google AdSense Integration & Policy-Safe Slot Loader
 *
 * SETUP INSTRUCTIONS:
 * 1. Deploy this site to a public HTTPS domain (AdSense does not run on localhost).
 * 2. Update `publisherId` and `slots` below with your real AdSense IDs.
 * 3. Update `/ads.txt` with your `pub-XXXXXXXXXXXXXXXX` ID.
 * 4. Change `enabled` from `false` to `true`.
 *
 * Tip: Append `?adpreview=1` to the URL to preview ad slot spacing locally.
 */
(function (global) {
  'use strict';

  const ADSENSE_CONFIG = {
    enabled: false,
    publisherId: 'ca-pub-XXXXXXXXXXXXXXXX',
    slots: {
      midBanner: '1111111111',
      footerBanner: '2222222222'
    }
  };

  function isPreviewMode() {
    try {
      return new URLSearchParams(global.location.search).get('adpreview') === '1';
    } catch (_err) {
      return false;
    }
  }

  function hasValidConfig() {
    return (
      ADSENSE_CONFIG.enabled === true &&
      /^ca-pub-\d{10,20}$/.test(ADSENSE_CONFIG.publisherId)
    );
  }

  function injectAdSenseScript(clientId) {
    if (document.querySelector('script[data-metascrub-adsense="true"]')) return;
    const script = document.createElement('script');
    script.async = true;
    script.src =
      'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' +
      encodeURIComponent(clientId);
    script.crossOrigin = 'anonymous';
    script.dataset.metascrubAdsense = 'true';
    document.head.appendChild(script);
  }

  function activateSlots() {
    const containers = document.querySelectorAll('.ad-slot-container[data-ad-slot-key]');
    if (containers.length === 0) return;

    const preview = isPreviewMode();
    const active = hasValidConfig();

    if (!active && !preview) {
      return;
    }

    if (active) {
      injectAdSenseScript(ADSENSE_CONFIG.publisherId);
    }

    containers.forEach((container) => {
      const key = container.dataset.adSlotKey;
      const slotId = ADSENSE_CONFIG.slots[key];

      if (active && slotId && /^\d+$/.test(slotId)) {
        container.classList.remove('hidden');
        const body = container.querySelector('.ad-slot-body');
        if (!body) return;
        body.innerHTML = '';

        const ins = document.createElement('ins');
        ins.className = 'adsbygoogle';
        ins.style.display = 'block';
        ins.setAttribute('data-ad-client', ADSENSE_CONFIG.publisherId);
        ins.setAttribute('data-ad-slot', slotId);
        ins.setAttribute('data-ad-format', 'auto');
        ins.setAttribute('data-full-width-responsive', 'true');
        body.appendChild(ins);

        try {
          (global.adsbygoogle = global.adsbygoogle || []).push({});
        } catch (_err) {
          // AdSense script initializes asynchronously
        }
      } else if (preview) {
        container.classList.remove('hidden');
        container.classList.add('ad-preview-mode');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', activateSlots);

  global.MetaScrubAdSense = {
    config: ADSENSE_CONFIG
  };
})(window);
