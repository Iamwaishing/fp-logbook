/**
 * Couple Log Book — 前端相片處理工具
 * 1. 自動產生輕量私密縮圖（最長邊 640px，約 40–60 KB）供時間軸極速瀏覽
 * 2. 支援「高清大圖模式（最長邊 2400px，畫質清晰、上傳快）」或「原圖直傳模式（最高 12 MB）」
 */
(function () {
  const MAX_ORIGINAL_BYTES = 12 * 1024 * 1024; // 12 MB 安全上限（確保 Apps Script 穩定接收）

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function (e) { resolve(e.target.result); };
      reader.onerror = function () { reject(new Error('讀取相片失敗')); };
      reader.readAsDataURL(file);
    });
  }

  function loadImage(dataUrl) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('無法解析圖片格式（若為 HEIC 請先於手機相簿設定相容格式）')); };
      img.src = dataUrl;
    });
  }

  function resizeToDataUrl(img, maxSide, quality, mimeType) {
    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (w > maxSide || h > maxSide) {
      if (w >= h) {
        h = Math.round((h * maxSide) / w);
        w = maxSide;
      } else {
        w = Math.round((w * maxSide) / h);
        h = maxSide;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL(mimeType || 'image/jpeg', quality);
  }

  /**
   * 準備單張相片的雙份上傳資料：{ fileName, mimeType, fullDataUrl, thumbDataUrl }
   * @param {File} file
   * @param {'hd' | 'original'} qualityMode
   */
  async function preparePhotoForUpload(file, qualityMode) {
    const rawDataUrl = await readFileAsDataUrl(file);
    const img = await loadImage(rawDataUrl);

    // 1. 永遠產生輕量縮圖供時間軸秒開
    const thumbDataUrl = resizeToDataUrl(img, 640, 0.78, 'image/jpeg');

    // 2. 決定主圖尺寸與格式
    let fullDataUrl;
    let finalMime = 'image/jpeg';

    if (qualityMode === 'original' && file.size <= MAX_ORIGINAL_BYTES && /^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      fullDataUrl = rawDataUrl;
      finalMime = file.type;
    } else {
      // 高清大圖（2400px，手機／電腦睇都極清，同時確保上傳下載穩定快速）
      const outMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      fullDataUrl = resizeToDataUrl(img, 2400, 0.88, outMime);
      finalMime = outMime;
    }

    return {
      fileName: file.name || 'photo.jpg',
      mimeType: finalMime,
      fullDataUrl: fullDataUrl,
      thumbDataUrl: thumbDataUrl
    };
  }

  window.ImageUtils = {
    preparePhotoForUpload: preparePhotoForUpload
  };
})();
