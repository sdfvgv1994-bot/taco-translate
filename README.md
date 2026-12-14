# taco-translate（對譯）

taco 自己用的手機翻譯小工具，網頁版，放在 GitHub Pages。

網址：https://sdfvgv1994-bot.github.io/taco-translate/

## 有什麼功能

- 打字翻譯：停下來不到一秒自動翻，93 種語言，選單分「常用、歐洲、亞洲、中東和中亞、非洲、美洲和太平洋」幾組（粵語、藏文等少數語言 MyMemory 不支援，要用 Gemini 或 Azure），可以一鍵對調。
- 語音輸入、朗讀譯文（用瀏覽器內建功能，Chrome 支援最好）。
- 拍照翻譯：按相機鈕直接開後鏡頭拍，或按相簿鈕選照片，Gemini（或 Azure Vision）讀出照片裡的字再翻，並自動認照片語言：外文翻成中文，中文翻成另一邊的語言。
- 「放大」：把譯文放到整個畫面給對方看。
- 紀錄與收藏：翻過的自動存，可以搜尋、收藏、刪除。
- 常用句：外送常用的中文句，點一下填進原文去翻，可以自己新增、刪除。
- 額度用完提示：Gemini 免費次數用完時跳出提示框，分得出是每分鐘上限（等一下再試）還是每天上限（台灣時間下午 4 點重算，美國夏令時間是下午 3 點），分不出來就兩種都講。
- 檢查翻譯：把譯文翻回原語言看意思有沒有歪，有 Gemini 或 Azure 金鑰時還能和 MyMemory 並排比。
- 「設定」可以選用哪一家翻譯：自動、固定 Gemini、固定 MyMemory、固定 Azure。
- 放大和檢查畫面打開時，Android 返回鍵只會關掉它們，不會離開網頁。
- 開過一次之後，沒網路也打得開，翻過的句子還看得到（新的句子要有網路才能翻）。

## 翻譯來源

- 沒填金鑰：用 MyMemory（免註冊，每天約 5,000 字元，比較不準，一次只能翻短句）。
- 在「設定」填 Gemini 金鑰（Google AI Studio 免費申請）：打字翻譯和拍照翻譯都改用 Gemini（模型 `gemini-3.5-flash-lite`）。注意：免費層送出的內容 Google 會拿去改善產品，敏感內容別丟。
- Azure（選填）：Azure Translator 金鑰和地區、Azure Vision 金鑰和端點（端點只收 `https://名稱.cognitiveservices.azure.com`）。2026-12 Azure 免費帳戶已停用，沒升級前 Azure 這條是斷的。
- 「自動」的順序：Gemini → Azure → MyMemory。

金鑰只存在自己手機的瀏覽器（localStorage），不會進到這個 repo。

## 檔案

- `web/core.js`：規則（語言表、組請求、讀回應、紀錄的增刪改），不碰畫面。
- `web/app.js`：畫面與操作。
- `web/sw.js`：離線也打得開（有網路拿最新的，沒網路用上次存的）。
- `web/index.html`、`web/style.css`、`web/manifest.webmanifest`、圖示
- `tests/test_core.js`：規則測試，`node --test tests/test_core.js`。
- `.github/workflows/pages.yml`：測試通過才部署到 Pages。

## 之後

面對面對話；拍照翻譯把譯文貼回照片上的原位置。
