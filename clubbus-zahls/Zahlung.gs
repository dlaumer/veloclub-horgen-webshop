/**
 * Clubbus: Zahlungslink (zahls.ch / Payrexx) + Webhook für Google Apps Script.
 *
 * EINRICHTUNG
 * 1. Projekteinstellungen > Skripteigenschaften hinzufügen:
 *      ZAHLS_INSTANCE    z.B. "veloclubhorgen"  (Teil vor .zahls.ch)
 *      ZAHLS_API_SECRET  API-Key aus dem Zahls-Dashboard (Einstellungen > API)
 *      WEBHOOK_TOKEN     langer Zufallsstring, den du selber erfindest
 * 2. Tabellenblatt "Buchungen" mit der Kopfzeile:
 *      A referenceId | B email | C betragChf | D status | E zahlungsId | F gebuehrChf
 *    (status: "offen" -> "bezahlt")
 * 3. Bereitstellen > Neue Bereitstellung > Web-App
 *      Ausführen als: Ich, Zugriff: Alle.
 *    Die /exec-URL + "?token=DEIN_WEBHOOK_TOKEN" im Zahls-Dashboard als
 *    Webhook eintragen (Einstellungen > Webhooks, Typ JSON).
 * 4. Nach jeder Code-Änderung: Bereitstellungen verwalten > neue Version.
 *
 * ABLAUF
 *   Buchung kommt rein -> neue Zeile (status "offen") -> createPaymentLink()
 *   -> Link in die Bestätigungsmail -> Mieter zahlt -> Zahls ruft doPost()
 *   -> wir prüfen die Zahlung nochmals direkt bei Zahls -> status "bezahlt"
 *   -> sendKeyCode() verschickt den Schlüsselbox-Code.
 */

var ZAHLS_API_BASE = "https://api.zahls.ch/v1";

// Wie lange der Link gültig ist (Minuten). Der Webshop nutzt 15; für einen
// Link in einer Bestätigungsmail braucht es mehr. Prüfe in der Zahls-
// Dokumentation, welcher Maximalwert erlaubt ist.
var LINK_VALIDITY_MINUTES = 1440;

// Wohin der Mieter nach der Zahlung zurückkehrt (nur Anzeige - die echte
// Bestätigung kommt immer über den Webhook, nie über diese Seite!).
var SUCCESS_URL = "https://example.ch/clubbus/danke";
var CANCEL_URL = "https://example.ch/clubbus/abgebrochen";

// ---------------------------------------------------------------------
// Signatur. WICHTIG: Zahls rechnet die Signatur mit PHPs http_build_query
// nach. encodeURIComponent lässt ! ' ( ) * ~ unkodiert -> dann stimmt die
// Signatur nicht und Zahls meldet "The API secret is not correct" (403),
// obwohl der Key richtig ist. Darum die Zeichen hier von Hand kodieren.
// ---------------------------------------------------------------------
function encodePhp_(s) {
  return encodeURIComponent(String(s))
    .replace(/[!'()*~]/g, function (c) {
      return "%" + c.charCodeAt(0).toString(16).toUpperCase();
    })
    .replace(/%20/g, "+");
}

function buildQuery_(entries) {
  return entries
    .map(function (e) {
      return encodePhp_(e[0]) + "=" + encodePhp_(e[1]);
    })
    .join("&");
}

function sign_(queryString, secret) {
  var bytes = Utilities.computeHmacSha256Signature(queryString, secret);
  return Utilities.base64Encode(bytes);
}

function prop_(name) {
  var v = PropertiesService.getScriptProperties().getProperty(name);
  if (!v) throw new Error("Skripteigenschaft fehlt: " + name);
  return v;
}

// ---------------------------------------------------------------------
// Zahlungslink erstellen.
// booking: { referenceId, betragChf, email, vorname, nachname, zweck }
// Gibt { url, gatewayId } zurück.
// ---------------------------------------------------------------------
function createPaymentLink(booking) {
  var instance = prop_("ZAHLS_INSTANCE");
  var secret = prop_("ZAHLS_API_SECRET");

  var entries = [
    ["model", "Gateway"],
    ["validity", String(LINK_VALIDITY_MINUTES)],
    ["skipResultPage", "1"],
    ["preAuthorization", "0"],
    ["chargeOnAuthorization", "0"],
    ["amount", String(Math.round(booking.betragChf * 100))], // in Rappen!
    ["currency", "CHF"],
    ["purpose", booking.zweck || "Clubbus " + booking.referenceId],
    ["referenceId", String(booking.referenceId)],
    ["successRedirectUrl", SUCCESS_URL],
    ["cancelRedirectUrl", CANCEL_URL],
    ["failedRedirectUrl", CANCEL_URL],
  ];
  if (booking.vorname) entries.push(["fields[forename][value]", booking.vorname]);
  if (booking.nachname) entries.push(["fields[surname][value]", booking.nachname]);
  if (booking.email) entries.push(["fields[email][value]", booking.email]);

  var signature = sign_(buildQuery_(entries), secret);
  var body = buildQuery_(entries.concat([["ApiSignature", signature], ["instance", instance]]));

  var res = UrlFetchApp.fetch(ZAHLS_API_BASE + "/Gateway/?instance=" + encodeURIComponent(instance), {
    method: "post",
    contentType: "application/x-www-form-urlencoded",
    headers: { Accept: "application/json" },
    payload: body,
    muteHttpExceptions: true,
  });

  var code = res.getResponseCode();
  var text = res.getContentText();
  if (code < 200 || code >= 300) {
    throw new Error("Zahls-Fehler " + code + ": " + text);
  }
  var json = JSON.parse(text);
  var data = Array.isArray(json.data) ? json.data[0] : json.data;
  if (!data || !data.link) throw new Error("Zahls: kein Link in der Antwort: " + text);
  return { url: data.link, gatewayId: data.id };
}

// Zum Ausprobieren (Ausführen > testCreateLink, Link steht im Protokoll).
function testCreateLink() {
  var r = createPaymentLink({
    referenceId: "TEST-" + Date.now(),
    betragChf: 50,
    email: "test@example.ch",
    vorname: "Max",
    nachname: "Muster",
    zweck: "Clubbus Test (Ausprobieren!)", // absichtlich mit Sonderzeichen
  });
  Logger.log(r.url);
}

// ---------------------------------------------------------------------
// Webhook von Zahls.
// Zahls schickt JSON { transaction: { id, status, amount, fee, referenceId, ... } }
// ---------------------------------------------------------------------
function doPost(e) {
  try {
    // 1) Token aus der URL prüfen (Zahls kann keinen eigenen Header setzen).
    if (!e.parameter || e.parameter.token !== prop_("WEBHOOK_TOKEN")) {
      return text_("forbidden");
    }

    var payload = JSON.parse(e.postData.contents);
    var tx = payload.transaction;
    if (!tx || tx.status !== "confirmed") return text_("ignored"); // nur bezahlte

    // 2) Zahlung nochmals direkt bei Zahls prüfen - nicht nur dem
    //    Webhook-Inhalt vertrauen, bevor ein Code rausgeht.
    var verified = fetchTransaction_(tx.id);
    if (!verified || verified.status !== "confirmed") return text_("not confirmed");

    // 3) Nur eine Ausführung gleichzeitig: Zahls kann denselben Webhook
    //    mehrfach schicken, der Code darf aber nur einmal rausgehen.
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Buchungen");
      var rows = sheet.getDataRange().getValues();
      var ref = String(verified.referenceId);
      for (var i = 1; i < rows.length; i++) {
        if (String(rows[i][0]) !== ref) continue;

        if (rows[i][3] === "bezahlt") return text_("already processed");

        // Betrag prüfen (Zahls rechnet in Rappen).
        var erwartetRappen = Math.round(Number(rows[i][2]) * 100);
        if (Number(verified.amount) !== erwartetRappen) {
          notifyAdmin_("Betrag stimmt nicht", ref + ": bezahlt " + verified.amount + ", erwartet " + erwartetRappen);
          return text_("amount mismatch");
        }

        var row = i + 1;
        sheet.getRange(row, 4).setValue("bezahlt");
        sheet.getRange(row, 5).setValue(verified.id); // fürs Rückerstatten nötig
        sheet.getRange(row, 6).setValue((Number(verified.fee) || 0) / 100);
        SpreadsheetApp.flush();

        sendKeyCode_(rows[i][1], ref);
        return text_("ok");
      }
      notifyAdmin_("Unbekannte Zahlung", "Referenz " + ref + " nicht in 'Buchungen' gefunden");
      return text_("unknown reference");
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    // Apps Script kann keinen Fehlerstatus (500) zurückgeben - Zahls
    // wiederholt den Webhook also nicht. Darum Fehler selber melden.
    notifyAdmin_("Webhook-Fehler", String(err));
    return text_("error");
  }
}

function text_(s) {
  return ContentService.createTextOutput(s);
}

// Transaktion direkt bei Zahls abfragen.
// Für GET ohne Parameter wird die Signatur über den leeren String berechnet.
// (Falls Zahls das ablehnt: in der Payrexx-Doku "Signature" nachlesen.)
function fetchTransaction_(id) {
  var instance = prop_("ZAHLS_INSTANCE");
  var secret = prop_("ZAHLS_API_SECRET");
  var signature = sign_("", secret);
  var url =
    ZAHLS_API_BASE + "/Transaction/" + encodeURIComponent(id) + "/?instance=" + encodeURIComponent(instance) +
    "&ApiSignature=" + encodeURIComponent(signature);
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { Accept: "application/json" } });
  if (res.getResponseCode() !== 200) return null;
  var json = JSON.parse(res.getContentText());
  return Array.isArray(json.data) ? json.data[0] : json.data;
}

// ---------------------------------------------------------------------
// Hier deine eigene Logik einsetzen
// ---------------------------------------------------------------------
function sendKeyCode_(email, referenceId) {
  var code = "1234"; // TODO: echten Schlüsselbox-Code einsetzen
  MailApp.sendEmail({
    to: email,
    subject: "Clubbus: Zahlung erhalten - dein Schlüsselbox-Code",
    body: "Danke für die Zahlung (Buchung " + referenceId + ").\n\nCode der Schlüsselbox: " + code,
  });
}

function notifyAdmin_(subject, message) {
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "Clubbus-Zahlung: " + subject, message);
}
