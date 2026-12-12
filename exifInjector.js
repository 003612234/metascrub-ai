/**
 * MetaScrub AI — Realistic Camera EXIF Injector
 * Uses piexifjs to inject authentic smartphone camera EXIF headers into cleaned JPEGs.
 */
(function (global) {
  'use strict';

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function formatExifDate(date) {
    const d = date || new Date();
    return (
      d.getFullYear() +
      ':' +
      pad2(d.getMonth() + 1) +
      ':' +
      pad2(d.getDate()) +
      ' ' +
      pad2(d.getHours()) +
      ':' +
      pad2(d.getMinutes()) +
      ':' +
      pad2(d.getSeconds())
    );
  }

  function dataUrlToBlob(dataUrl) {
    const parts = dataUrl.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(parts[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
      u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Failed to read image data URL.'));
      reader.readAsDataURL(blob);
    });
  }

  /**
   * Injects realistic Apple iPhone 15 Pro EXIF metadata into a clean JPEG Blob.
   * Returns { blob, injectedTags }.
   */
  async function injectCameraExif(jpegBlob, width, height) {
    if (!global.piexif) {
      throw new Error('EXIF engine (piexifjs) is not loaded.');
    }

    const now = new Date();
    const exifTimestamp = formatExifDate(now);
    const subSec = String(now.getMilliseconds()).padStart(3, '0');

    const zeroth = {};
    zeroth[global.piexif.ImageIFD.Make] = 'Apple';
    zeroth[global.piexif.ImageIFD.Model] = 'iPhone 15 Pro';
    zeroth[global.piexif.ImageIFD.Orientation] = 1;
    zeroth[global.piexif.ImageIFD.XResolution] = [72, 1];
    zeroth[global.piexif.ImageIFD.YResolution] = [72, 1];
    zeroth[global.piexif.ImageIFD.ResolutionUnit] = 2;
    zeroth[global.piexif.ImageIFD.Software] = '17.5.1';
    zeroth[global.piexif.ImageIFD.DateTime] = exifTimestamp;
    zeroth[global.piexif.ImageIFD.YCbCrPositioning] = 1;

    const exif = {};
    exif[global.piexif.ExifIFD.ExposureTime] = [1, 120];
    exif[global.piexif.ExifIFD.FNumber] = [178, 100];
    exif[global.piexif.ExifIFD.ExposureProgram] = 2; // Normal program
    exif[global.piexif.ExifIFD.ISOSpeedRatings] = 125;
    exif[global.piexif.ExifIFD.ExifVersion] = '0232';
    exif[global.piexif.ExifIFD.DateTimeOriginal] = exifTimestamp;
    exif[global.piexif.ExifIFD.DateTimeDigitized] = exifTimestamp;
    exif[global.piexif.ExifIFD.SubSecTimeOriginal] = subSec;
    exif[global.piexif.ExifIFD.SubSecTimeDigitized] = subSec;
    exif[global.piexif.ExifIFD.MeteringMode] = 5; // Pattern
    exif[global.piexif.ExifIFD.Flash] = 16; // Off, Did not fire
    exif[global.piexif.ExifIFD.FocalLength] = [6765, 1000];
    exif[global.piexif.ExifIFD.ColorSpace] = 1; // sRGB
    exif[global.piexif.ExifIFD.PixelXDimension] = width;
    exif[global.piexif.ExifIFD.PixelYDimension] = height;
    exif[global.piexif.ExifIFD.SensingMethod] = 2; // One-chip color area
    exif[global.piexif.ExifIFD.ExposureMode] = 0; // Auto
    exif[global.piexif.ExifIFD.WhiteBalance] = 0; // Auto
    exif[global.piexif.ExifIFD.FocalLengthIn35mmFilm] = 24;
    exif[global.piexif.ExifIFD.SceneCaptureType] = 0;
    exif[global.piexif.ExifIFD.LensMake] = 'Apple';
    exif[global.piexif.ExifIFD.LensModel] = 'iPhone 15 Pro back triple camera 6.765mm f/1.78';

    const exifObj = {
      '0th': zeroth,
      Exif: exif,
      GPS: {},
      '1st': {},
      thumbnail: null
    };

    const exifBytes = global.piexif.dump(exifObj);
    const jpegDataUrl = await blobToDataUrl(jpegBlob);
    const withExifDataUrl = global.piexif.insert(exifBytes, jpegDataUrl);
    const finalBlob = dataUrlToBlob(withExifDataUrl);

    const injectedTags = [
      { category: 'Camera EXIF', key: 'Make / Model', value: 'Apple iPhone 15 Pro' },
      { category: 'Camera EXIF', key: 'Lens', value: '24mm f/1.78 (6.765mm)' },
      { category: 'Camera EXIF', key: 'ISO / Exposure', value: 'ISO 125 · 1/120s' },
      { category: 'Camera EXIF', key: 'Software', value: 'iOS 17.5.1' },
      { category: 'Camera EXIF', key: 'DateTimeOriginal', value: exifTimestamp },
      { category: 'Camera EXIF', key: 'ColorSpace / Size', value: 'sRGB · ' + width + '×' + height }
    ];

    return {
      blob: finalBlob,
      injectedTags: injectedTags
    };
  }

  global.MetaScrubExif = {
    injectCameraExif: injectCameraExif,
    formatExifDate: formatExifDate
  };
})(window);
