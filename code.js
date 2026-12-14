/**
 * Gemini APIを利用して、車検証ファイルを「日付8桁_使用者名_車両番号_車体番号.pdf」に自動リネームし、
 * その後Chatworkに通知します。
 * このスクリプトは承認プロセスを介さず、直接ファイルをリネーム・通知します。
 */

// ▼▼▼ 設定項目 ▼▼▼
// 1. 自動リネームを適用したいフォルダのID
const pro_TARGET_FOLDER_ID = "1vP-Y3TsLFDKbY4K79cks6mJVivnSdR7l";

// 2. スクリプトプロパティに以下の3つを設定してください
//    - GEMINI_API_KEY      : Google AI Studioで取得したAPIキー
//    - CHATWORK_API_TOKEN  : ChatworkのAPI設定から発行したAPIトークン
//    - CHATWORK_ROOM_ID    : 通知したいChatworkのルームID
// ▲▲▲ 設定項目 ▲▲▲

// Gemini APIのエンドポイントURL
// この行は gemini-version-manager がモデル名を書き換える行なので形を変えずに残す。呼び出しではモデル名だけ取り出して使う（ファイル末尾の geminiFetch_）
const pro_GEMINI_API_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent?key=";


/**
 * Google Driveが付与する「のコピー」サフィックスを除去する。
 * 例: "scan001.pdf のコピー" → "scan001.pdf"
 *     "file.pdf のコピー のコピー" → "file.pdf"
 */
function pro_stripCopySuffix(fileName) {
  return fileName.replace(/( のコピー)+$/g, '');
}


/**
 * メインの処理関数。
 */
function pro_renameFilesInSimpleFolder() {
  try {
    const folder = DriveApp.getFolderById(pro_TARGET_FOLDER_ID);
    const files = folder.getFiles();
    const namePattern = /^\d{8}_.+/;

    while (files.hasNext()) {
      const file = files.next();
      const originalFileName = file.getName();

      // 承認版Renamerでリネーム済み([R]付き)のファイルはスキップし、二重リネームを防止
      if (originalFileName.endsWith('[R].pdf')) continue;

      // 「のコピー」を除去してからパターンマッチ（リネーム済みファイルのコピーも正しくスキップ）
      const cleanFileName = pro_stripCopySuffix(originalFileName);

      if (!namePattern.test(cleanFileName) && !cleanFileName.startsWith("[AI_ERROR]")) {
        console.log(`未処理ファイルを検出: ${originalFileName}`);

        // 「のコピー」が付いていた場合、先にファイル名をクリーンにする
        if (cleanFileName !== originalFileName) {
          file.setName(cleanFileName);
          console.log(`コピーサフィックス除去: ${originalFileName} -> ${cleanFileName}`);
        }

        const suggestedName = pro_getSuggestedNameFromGemini(file);

        if (suggestedName && !suggestedName.startsWith("エラー")) {
          const finalName = pro_normalizeToHalfWidth(suggestedName.split('\n')[0].trim());

          // クリーン済みファイル名から拡張子を取得（「のコピー」混入を防止）
          let originalExtension = '';
          const lastDotIndex = cleanFileName.lastIndexOf('.');
          if (lastDotIndex > 0 && lastDotIndex < cleanFileName.length - 1) {
            originalExtension = cleanFileName.substring(lastDotIndex);
          }

          // 拡張子がない/非PDFだがMIMEタイプがPDFの場合、.pdfを強制付与
          if (!originalExtension && file.getMimeType() === 'application/pdf') {
            originalExtension = '.pdf';
          }
          const newName = `${finalName}${originalExtension}`;

          // 競合防止: チャット通知をリネーム前に実行
          // BPO Pipeline Aがリネーム済みファイルを即座にarchiveに移動する可能性があるため、
          // 通知が確実に送信された後にリネームを行う
          // [reprocess] マーク付き = 再中継ファイル → 通知スキップ
          const fileDesc = file.getDescription() || '';
          if (fileDesc.indexOf('[reprocess]') < 0) {
            pro_postFileToChatwork(file, cleanFileName, newName);
          } else {
            console.log(`再処理ファイルのため通知スキップ: ${cleanFileName}`);
          }

          file.setName(newName);
          console.log(`リネームしました: ${cleanFileName} -> ${newName}`);

        } else {
          console.error(`AIによる解析に失敗したため、ファイル名を変更してスキップします: ${cleanFileName}`);
          file.setName(`[AI_ERROR]_${cleanFileName}`);
        }
      }
    }
  } catch (e) {
    console.error(`エラーが発生しました: ${e.toString()}`);
  }
}

/**
 * リネームされたファイルの情報をChatworkにメッセージとして投稿する関数
 * リネーム前に呼び出されるため、新ファイル名は引数で受け取る
 * @param {GoogleAppsScript.Drive.File} file - 投稿するファイルオブジェクト
 * @param {string} originalFileName - 元のファイル名
 * @param {string} newFileName - リネーム後のファイル名（リネーム実行前に通知するため引数で受け取る）
 */
function pro_postFileToChatwork(file, originalFileName, newFileName) {
  const properties = PropertiesService.getScriptProperties();
  const apiToken = properties.getProperty('CHATWORK_API_TOKEN');
  const roomId = properties.getProperty('CHATWORK_ROOM_ID');

  if (!apiToken || !roomId) {
    console.error("ChatworkのAPIトークンまたはルームIDがスクリプトプロパティに設定されていません。");
    return;
  }

  const url = `https://api.chatwork.com/v2/rooms/${roomId}/messages`;

  const fileUrl = file.getUrl();

  // リネーム前に通知するため、file.getName()ではなく引数のnewFileNameを使用
  const messageBody = `[info][title]車検証ファイルが自動リネームされました[/title]新ファイル名: ${newFileName}\n${fileUrl}[/info]`;


  const payload = {
    body: messageBody,
  };

  const options = {
    method: 'post',
    headers: {
      'X-ChatWorkToken': apiToken,
    },
    payload: payload,
    muteHttpExceptions: true,
  };

  try {
    const response = UrlFetchApp.fetch(url, options);
    const responseCode = response.getResponseCode();
    const responseBody = response.getContentText();

    if (responseCode === 200) {
      console.log("Chatworkへのファイル投稿に成功しました。");
    } else {
      console.error(`Chatworkへの投稿に失敗しました。ステータス: ${responseCode}, 応答: ${responseBody}`);
    }
  } catch (e) {
    console.error(`Chatwork API呼び出し中にエラー: ${e.toString()}`);
  }
}


/**
 * 全角英数字を半角に変換する関数。
 * Gemini が全角数字・英字を返した場合のフォールバック。
 */
function pro_normalizeToHalfWidth(str) {
  return str.replace(/[Ａ-Ｚａ-ｚ０-９]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
  );
}

/**
 * Gemini APIに画像を送信し、推奨ファイル名を取得する関数。
 */
function pro_getSuggestedNameFromGemini(file) {
  try {
    // ★★ 更新: 新しいプロンプトをここに反映 ★★
    const prompt = `
      この自動車検査証の画像から以下の情報を抽出してください。
      1.  **記録年月日**: (例: 令和6年10月24日)
      2.  **交付年月日**: (例: 令和6年10月20日)
      3.  **使用者の氏名又は名称**:
      4.  **所有者の氏名又は名称**:
      5.  **登録番号**: (例: 品川 300 わ 1234)
      6.  **車台番号**:
      7.  **返納証明書フラグ**: (画像内に「返納証明書」「自動車検査証返納証明書」といった記載があれば true, なければ false)

      そして、以下のルールに厳密に従って、ファイル名を**1行の文字列**として生成してください。

      # ファイル名形式
      (日付)_(フラグ)_(使用者名)_(登録番号)_(車台番号)

      # ルール詳細

      1.  **(日付) の決定:**
          * **抹消の場合:** (ルール7の「返納証明書フラグ」が true の場合)、抽出した「交付年月日」をYYYYMMDD形式（西暦）に変換して使用します。
          * **上記以外の場合:** 抽出した「記録年月日」をYYYYMMDD形式（西暦）に変換して使用します。

      2.  **(フラグ) の決定 (オプション):**
          * **抹消の場合:** (ルール7の「返納証明書フラグ」が true の場合)、日付の直後に \`_抹消\` を追加します。
          * **更新の場合:** (抹消ではない AND 「記録年月日」と「交付年月日」が異なる日付の場合)、日付の直後に \`_更新\` を追加します。
          * **上記以外の場合:** フラグは追加しません (日付の直後は \`_\` になります)。

      3.  **(使用者名) の決定:**
          * **もし「使用者の氏名又は名称」が「***」の場合:** 「所有者の氏名又は名称」を使用します。
          * **もし「使用者の氏名又は名称」が「株式会社橋本商会」 AND 「登録番号」に「わ」が含まれる場合:** \`(株)橋本ﾚﾝﾀｶｰ\` という文字列を使用します。
          * **上記以外の場合:** 「使用者の氏名又は名称」を使用します。

      4.  **短縮・整形ルール:**
          * (使用者名)、(登録番号)、(車台番号) に含まれる全ての空白（半角・全角）は、**完全に削除**してください。
          * **数字・英字は必ず半角（ASCII）を使用してください。** 全角数字（０１２３…）や全角英字（Ａ～Ｚ、ａ～ｚ）は使用禁止です。
          * (使用者名) に含まれる法人格は、以下のように短縮してください。
              * \`株式会社\` → \`(株)\`
              * \`合同会社\` → \`(同)\`
              * （その他、有限会社→(有) など、一般的な法人格も同様に短縮してください）

      5.  **結合ルール:**
          * 各要素（日付、(使用者名)、(登録番号)、(車台番号)）は、必ずアンダースコア(_)で区切ってください。
          * (フラグ) が存在する場合、\`日付_フラグ_使用者名...\` のようになります。
          * (フラグ) が存在しない場合、\`日付_使用者名...\` のようになります。

      6.  **最終出力ルール:**
          * 説明、前置き、箇条書き、追加のテキストは一切含めないでください。
          * **応答は、生成されたファイル名文字列のみ**にしてください。
    `;

    const imageBlob = file.getBlob();
    const base64ImageData = Utilities.base64Encode(imageBlob.getBytes());
    const payload = { contents: [{ parts: [ { text: prompt }, { inlineData: { mimeType: imageBlob.getContentType(), data: base64ImageData } } ] }] };
    const options = { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true };

    const apiKey = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
    if (!apiKey) {
      console.error("Gemini APIキーがスクリプトプロパティに設定されていません。");
      return "エラー: APIキー未設定";
    }

    // キーは URL に載せずヘッダーで渡す（URL が例外文・ログに出てもキーが漏れない。hs-platform #2）
    const response = geminiFetch_(geminiModelFromUrl_(pro_GEMINI_API_URL), apiKey, options);
    const result = JSON.parse(response.getContentText());

    if (result.candidates && result.candidates[0].content.parts[0].text) {
      return result.candidates[0].content.parts[0].text.trim();
    } else {
      console.error("Gemini APIからの応答が無効です:", result);
      return "エラー: APIからの無効な応答";
    }
  } catch (e) {
    console.error(`Gemini API呼び出し中にエラー: ${e.toString()}`);
    return `エラー: ${e.message}`;
  }
}


/**
 * トリガー設定用の関数。
 */
function pro_createTimeDrivenTrigger() {
  const allTriggers = ScriptApp.getProjectTriggers();
  for (const trigger of allTriggers) {
    if (trigger.getHandlerFunction() === "pro_renameFilesInSimpleFolder") {
      ScriptApp.deleteTrigger(trigger);
    }
  }

  ScriptApp.newTrigger("pro_renameFilesInSimpleFolder")
    .timeBased()
    .everyMinutes(10)
    .create();

  console.log("10分ごとの自動実行トリガーを設定しました。");
}

// ==== Gemini 呼び出し（キーはヘッダー渡し・呼び先は GEMINI_BASE_URL で切替。hs-platform #2 段階2b） ====
// 信和商事様自賠責処理・Syakensyo-Renamer-with-check と同じ決まり:
// - キーは URL の ?key= に載せず、x-goog-api-key ヘッダーで渡す
// - 呼び先はスクリプトプロパティ GEMINI_BASE_URL。空なら Google に直接（キーは今の GEMINI_API_KEY）
// - 社内の Gemini の窓口（hsp-gemini）を通すときは GEMINI_BASE_URL に窓口の URL（社内の hs-platform docs/GEMINI.md）を入れ、
//   キーはスクリプトプロパティ HSP_GEMINI_KEY（三浦さんが発行した hsp_… の鍵）。Google のキーは窓口に送らない
//   戻すときは GEMINI_BASE_URL を消すだけ
var GEMINI_GOOGLE_BASE = 'https://generativelanguage.googleapis.com';
function geminiModelFromUrl_(url) {
  return String(url).replace(/^.*\/models\//, '').replace(/:generateContent.*$/, '');
}
function geminiBaseUrl_() {
  var base = PropertiesService.getScriptProperties().getProperty('GEMINI_BASE_URL');
  return String(base || GEMINI_GOOGLE_BASE).replace(/\/+$/, '');
}
function geminiFetch_(model, googleApiKey, options) {
  var base = geminiBaseUrl_();
  var key = googleApiKey;
  if (base !== GEMINI_GOOGLE_BASE) {
    key = PropertiesService.getScriptProperties().getProperty('HSP_GEMINI_KEY') || '';
  }
  var opts = {};
  var src = options || {};
  for (var k in src) { if (Object.prototype.hasOwnProperty.call(src, k)) opts[k] = src[k]; }
  var headers = {};
  var srcHeaders = src.headers || {};
  for (var h in srcHeaders) { if (Object.prototype.hasOwnProperty.call(srcHeaders, h)) headers[h] = srcHeaders[h]; }
  if (key) headers['x-goog-api-key'] = key;
  opts.headers = headers;
  return UrlFetchApp.fetch(base + '/v1beta/models/' + model + ':generateContent', opts);
}
