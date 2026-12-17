// Talks to the TAKweb watch API: polls the contacts, sends the own GPS position with the chosen status.
import Toybox.Application;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.PersistedContent;
import Toybox.Math;
import Toybox.Position;
import Toybox.Time;
import Toybox.Timer;
import Toybox.WatchUi;

const DEFAULT_STATUSES = ["OK", "Moving", "Halt", "Contact", "Help"];

class TakClient {
    var base = "";        // https://takweb.example
    var token = "";       // watch token from the link (#w=...)
    var interval = 30;    // seconds between position reports
    var sendPos = true;
    var visible = true;   // app view on screen: poll faster

    var data = null;      // last answer of /api/watch/state?lite=1
    var error = "";       // last error, "" when fine
    var status = "";      // chosen status, sent with the position
    var statusKnown = false;
    var fix = null;       // [lat, lon] in degrees
    var acc = 0;
    var course = 0.0;
    var speed = 0.0;
    var sent = 0;         // positions accepted by the server
    var lastState = 0;    // time of the last good state answer (s)
    var mapData = null;   // last answer of /api/watch/map?lite=1: { ref: [lat, lon], f: [{ n, t, c, k, p: [x, y, ...] }] }
    var showMap = true;   // draw the map content (missions, data packages, drawings) in the radar

    hidden var timer = null;
    hidden var busyState = false;
    hidden var busyPos = false;
    hidden var busyMap = false;
    hidden var lastMap = 0;
    hidden var lastPoll = 0;
    hidden var lastSent = 0;

    function initialize() {
        configure();
    }

    // read the settings; the watch link holds the server and the token:
    // https://takweb.example/eud/watch/#w=TOKEN
    function configure() {
        var link = Application.Properties.getValue("watchLink");
        link = link == null ? "" : strip(link.toString());
        base = "";
        token = "";
        var i = link.find("/eud/watch");
        var t = link.find("w=");
        if (i != null && t != null && t > i) {
            base = link.substring(0, i);
            token = link.substring(t + 2, link.length());
            var amp = token.find("&");
            if (amp != null) {
                token = token.substring(0, amp);
            }
        }
        var iv = Application.Properties.getValue("interval");
        interval = iv == null ? 30 : iv.toNumber();
        if (interval < 5) {
            interval = 5;
        }
        var sp = Application.Properties.getValue("sendPos");
        sendPos = sp == null ? true : sp;
        var sm = Application.Properties.getValue("showMap");
        showMap = sm == null ? true : sm;
        data = null;
        mapData = null;
        error = "";
        lastPoll = 0;
        lastMap = 0;
    }

    function configured() {
        return !base.equals("") && !token.equals("");
    }

    function start() {
        Position.enableLocationEvents(Position.LOCATION_CONTINUOUS, method(:onPosition));
        timer = new Timer.Timer();
        timer.start(method(:onTick), 1000, true);
        onTick();
    }

    function stop() {
        Position.enableLocationEvents(Position.LOCATION_DISABLE, method(:onPosition));
        if (timer != null) {
            timer.stop();
        }
    }

    function now() {
        return Time.now().value();
    }

    function onTick() as Void {
        if (!configured()) {
            return;
        }
        var t = now();
        if (!busyState && t - lastPoll >= (visible ? 4 : 15)) {
            poll();
        } else if (showMap && visible && data != null && !busyMap && !busyState && t - lastMap >= 60) {
            pollMap();
        }
        if (sendPos && fix != null && !busyPos && t - lastSent >= interval) {
            sendPosition();
        }
        WatchUi.requestUpdate();
    }

    function poll() {
        busyState = true;
        lastPoll = now();
        Communications.makeWebRequest(base + "/api/watch/state", { "lite" => "1", "max" => "20" }, {
            :method => Communications.HTTP_REQUEST_METHOD_GET,
            :headers => { "X-Watch-Token" => token },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        }, method(:onState));
    }

    function onState(code as Number, body as Null or ByteArray or Dictionary or String or PersistedContent.Iterator) as Void {
        busyState = false;
        if (code == 200 && body instanceof Dictionary) {
            var d = body as Dictionary;
            data = d;
            error = "";
            lastState = now();
            if (!statusKnown && d["st"] != null) {
                status = d["st"];
                statusKnown = true;
            }
        } else {
            error = describe(code, body);
        }
        WatchUi.requestUpdate();
    }

    // map content around me, every minute (the server keeps it current)
    function pollMap() {
        busyMap = true;
        lastMap = now();
        Communications.makeWebRequest(base + "/api/watch/map", { "lite" => "1", "max" => "350", "r" => "15000" }, {
            :method => Communications.HTTP_REQUEST_METHOD_GET,
            :headers => { "X-Watch-Token" => token },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        }, method(:onMap));
    }

    function onMap(code as Number, body as Null or ByteArray or Dictionary or String or PersistedContent.Iterator) as Void {
        busyMap = false;
        if (code == 200 && body instanceof Dictionary) {
            mapData = body as Dictionary;
        } else if (code == -402 || code == -403) {
            error = "Map too large for this watch.";
        }
        WatchUi.requestUpdate();
    }

    function setShowMap(on) {
        showMap = on;
        Application.Properties.setValue("showMap", on);
        if (on) {
            lastMap = 0;
        }
    }

    function sendPosition() {
        busyPos = true;
        lastSent = now();
        var body = { "lat" => fix[0], "lon" => fix[1], "acc" => acc, "course" => course, "speed" => speed };
        if (statusKnown) {
            body.put("status", status);
        }
        Communications.makeWebRequest(base + "/api/watch/pos", body, {
            :method => Communications.HTTP_REQUEST_METHOD_POST,
            :headers => { "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON, "X-Watch-Token" => token },
            :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
        }, method(:onPos));
    }

    function onPos(code as Number, body as Null or ByteArray or Dictionary or String or PersistedContent.Iterator) as Void {
        busyPos = false;
        var d = body instanceof Dictionary ? (body as Dictionary) : null;
        if (code == 200 && d != null && d["ok"] == true) {
            sent += 1;
        } else if (code == 200 && d != null && d["error"] != null) {
            error = "TAK: " + d["error"];
        } else if (code != 200) {
            error = describe(code, body);
        }
        WatchUi.requestUpdate();
    }

    // status from the menu: sent at once with the next position report
    function setStatus(s) {
        status = s;
        statusKnown = true;
        lastSent = 0;
        onTick();
    }

    function statuses() {
        if (data != null && data["sts"] instanceof Array && data["sts"].size() > 0) {
            return data["sts"];
        }
        return DEFAULT_STATUSES;
    }

    function onPosition(info as Position.Info) as Void {
        var p = info.position;
        var q = info.accuracy;
        if (p == null || q == null || q < Position.QUALITY_POOR) {
            return;
        }
        fix = p.toDegrees();
        acc = q >= Position.QUALITY_GOOD ? 5 : (q >= Position.QUALITY_USABLE ? 15 : 50);
        var hd = info.heading;
        course = hd == null ? 0.0 : Math.toDegrees(hd);
        if (course < 0) {
            course += 360.0;
        }
        var sp = info.speed;
        speed = sp == null ? 0.0 : sp;
    }

    function describe(code, body) {
        if (body instanceof Dictionary) {
            var e = (body as Dictionary)["error"];
            if (e != null) {
                return e.toString();
            }
        }
        if (code == 401) {
            return "Watch link not valid (any more). Ask the admin for a new one.";
        }
        if (code == 503) {
            return "No OpenTAKServer on this TAKweb server.";
        }
        if (code == -104) {
            return "Phone not connected (Bluetooth / Garmin Connect).";
        }
        if (code == -300) {
            return "No answer from the server (timeout).";
        }
        if (code == -400) {
            return "Server answer is not JSON. Check the watch link.";
        }
        if (code == -402 || code == -403) {
            return "Server answer too large for this watch.";
        }
        if (code == -1001) {
            return "HTTPS with a valid certificate needed.";
        }
        if (code == 404) {
            return "Server has no watch API (update TAKweb).";
        }
        return "Error " + code;
    }
}

function strip(s) {
    var a = 0;
    var b = s.length();
    while (a < b && (s.substring(a, a + 1).equals(" ") || s.substring(a, a + 1).equals("\n"))) {
        a += 1;
    }
    while (b > a && (s.substring(b - 1, b).equals(" ") || s.substring(b - 1, b).equals("\n"))) {
        b -= 1;
    }
    return s.substring(a, b);
}
