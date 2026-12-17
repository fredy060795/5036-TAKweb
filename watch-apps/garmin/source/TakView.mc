// Radar (friend/foe around me, distance rings) and list (nearest first) of the TAK contacts.
import Toybox.Activity;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.WatchUi;

const RANGES = [100, 250, 500, 1000, 2000, 5000, 10000, 25000, 50000];
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

const COLOR_FRIEND = 0x00CCFF;
const COLOR_HOSTILE = 0xFF3333;
const COLOR_NEUTRAL = 0x33DD55;
const COLOR_UNKNOWN = 0xFFDD00;

class TakView extends WatchUi.View {
    var mode = 0;        // 0 radar, 1 list
    var rangeIdx = 2;    // 500 m
    var scroll = 0;
    var headUp = false;  // rotate the radar with the walking direction
    hidden var rows = 4;

    function initialize() {
        View.initialize();
    }

    function onShow() {
        getClient().visible = true;
    }

    function onHide() {
        getClient().visible = false;
    }

    function toggleMode() {
        mode = mode == 0 ? 1 : 0;
        scroll = 0;
        WatchUi.requestUpdate();
    }

    // down button / swipe up
    function next() {
        if (mode == 0) {
            rangeIdx = rangeIdx < RANGES.size() - 1 ? rangeIdx + 1 : rangeIdx;
        } else if (scroll + rows < contacts().size()) {
            scroll += 1;
        }
        WatchUi.requestUpdate();
    }

    // up button / swipe down
    function prev() {
        if (mode == 0) {
            rangeIdx = rangeIdx > 0 ? rangeIdx - 1 : 0;
        } else if (scroll > 0) {
            scroll -= 1;
        }
        WatchUi.requestUpdate();
    }

    function contacts() {
        var d = getClient().data;
        if (d != null && d["c"] instanceof Array) {
            return d["c"];
        }
        return [];
    }

    function onUpdate(dc) {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();
        var c = getClient();
        if (!c.configured()) {
            message(dc, "Garmin Connect app > TAKweb Watch > Settings: paste the watch link from the TAKweb admin.", Graphics.COLOR_WHITE);
            return;
        }
        if (c.data == null) {
            message(dc, c.error.equals("") ? "Connecting ..." : c.error, c.error.equals("") ? Graphics.COLOR_WHITE : COLOR_UNKNOWN);
            return;
        }
        if (mode == 0) {
            radar(dc, c);
        } else {
            list(dc, c);
        }
    }

    function message(dc, text, color) {
        var w = dc.getWidth();
        var h = dc.getHeight();
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        var fit = Graphics.fitTextToArea(text, Graphics.FONT_XTINY, w * 0.75, h * 0.7, true);
        dc.drawText(w / 2, h / 2, Graphics.FONT_XTINY, fit, Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    function radar(dc, c) {
        var w = dc.getWidth();
        var h = dc.getHeight();
        var cx = w / 2;
        var cy = h / 2;
        var r = (w < h ? w : h) / 2 - 6;
        var range = RANGES[rangeIdx];
        var rot = 0.0;
        if (headUp) {
            var ai = Activity.getActivityInfo();
            if (ai != null && ai.currentHeading != null) {
                rot = Math.toDegrees(ai.currentHeading);
            }
        }

        // rings, cross and north
        dc.setPenWidth(1);
        dc.setColor(0x225566, Graphics.COLOR_TRANSPARENT);
        dc.drawCircle(cx, cy, r);
        dc.drawCircle(cx, cy, r / 2);
        dc.drawLine(cx - r, cy, cx + r, cy);
        dc.drawLine(cx, cy - r, cx, cy + r);
        var na = Math.toRadians(-rot);
        dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx + (r - 10) * Math.sin(na), cy - (r - 10) * Math.cos(na), Graphics.FONT_XTINY, "N",
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);

        // me
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.fillPolygon([[cx, cy - 6], [cx - 4, cy + 4], [cx + 4, cy + 4]]);

        // contacts, farthest first so the nearest stay on top
        var list = contacts();
        for (var i = list.size() - 1; i >= 0; i--) {
            var k = list[i];
            if (k["d"] == null || k["b"] == null) {
                continue;
            }
            var frac = k["d"].toFloat() / range;
            var outside = frac > 1.0;
            if (outside) {
                frac = 1.0;
            }
            var a = Math.toRadians(k["b"].toFloat() - rot);
            var x = cx + r * frac * Math.sin(a);
            var y = cy - r * frac * Math.cos(a);
            if (outside) {
                dc.setColor(kindColor(k["k"]), Graphics.COLOR_TRANSPARENT);
                dc.fillCircle(x, y, 2);
            } else {
                marker(dc, k["k"], x, y, 5);
                if (i < 3) {
                    dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
                    dc.drawText(x, y + 6, Graphics.FONT_XTINY, short(k["n"], 8), Graphics.TEXT_JUSTIFY_CENTER);
                }
            }
        }

        // range at the top, link state as a dot next to it
        var fh = dc.getFontHeight(Graphics.FONT_XTINY);
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, 4, Graphics.FONT_XTINY, dist(range), Graphics.TEXT_JUSTIFY_CENTER);
        dc.setColor(linkColor(c), Graphics.COLOR_TRANSPARENT);
        dc.fillCircle(cx + dc.getTextWidthInPixels(dist(range), Graphics.FONT_XTINY) / 2 + 6, 4 + fh / 2, 3);

        // nearest hostile (else nearest contact) at the bottom
        var near = null;
        for (var j = 0; j < list.size(); j++) {
            if ("h".equals(list[j]["k"])) {
                near = list[j];
                break;
            }
        }
        if (near == null && list.size() > 0) {
            near = list[0];
        }
        var bottom = "";
        if (!c.error.equals("")) {
            dc.setColor(COLOR_UNKNOWN, Graphics.COLOR_TRANSPARENT);
            bottom = short(c.error, 22);
        } else if (near != null && near["d"] != null) {
            dc.setColor(kindColor(near["k"]), Graphics.COLOR_TRANSPARENT);
            bottom = short(near["n"], 10) + " " + dist(near["d"]) + " " + dir(near["b"]);
        } else {
            dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
            bottom = c.fix == null ? "no GPS yet" : "no contacts";
        }
        dc.drawText(cx, h - fh - 6, Graphics.FONT_XTINY, bottom, Graphics.TEXT_JUSTIFY_CENTER);
    }

    function list(dc, c) {
        var w = dc.getWidth();
        var h = dc.getHeight();
        var font = Graphics.FONT_XTINY;
        var fh = dc.getFontHeight(font);
        var round = System.getDeviceSettings().screenShape == System.SCREEN_SHAPE_ROUND;
        var top = (h * 0.17).toNumber();
        var foot = (h * 0.83).toNumber();
        var rh = fh + 2;
        rows = (foot - top - fh) / rh;
        if (rows < 1) {
            rows = 1;
        }

        // header: callsign, status
        var d = c.data;
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        var head = short(d["cs"], 12) + (c.status.equals("") ? "" : " - " + c.status);
        dc.drawText(w / 2, top - fh, font, head, Graphics.TEXT_JUSTIFY_CENTER);
        dc.setColor(linkColor(c), Graphics.COLOR_TRANSPARENT);
        dc.fillRectangle(w * 0.2, top + 1, w * 0.6, 1);

        var list = contacts();
        var max = w < 220 ? 9 : 13;
        for (var i = scroll; i < list.size() && i < scroll + rows; i++) {
            var k = list[i];
            var y = top + 4 + (i - scroll) * rh;
            var x0 = 6;
            if (round) {
                var dy = y + fh / 2 - h / 2;
                if (dy < 0) {
                    dy = -dy;
                }
                var half = Math.sqrt((h / 2) * (h / 2) - dy * dy);
                x0 = (w / 2 - half + 6).toNumber();
            }
            marker(dc, k["k"], x0 + 5, y + fh / 2, 4);
            dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
            dc.drawText(x0 + 13, y, font, short(k["n"], max), Graphics.TEXT_JUSTIFY_LEFT);
            dc.setColor(kindColor(k["k"]), Graphics.COLOR_TRANSPARENT);
            dc.drawText(w - x0, y, font, dist(k["d"]) + " " + dir(k["b"]), Graphics.TEXT_JUSTIFY_RIGHT);
        }

        // footer: count, sent positions or the last error
        var foot1 = "";
        if (!c.error.equals("")) {
            dc.setColor(COLOR_UNKNOWN, Graphics.COLOR_TRANSPARENT);
            foot1 = short(c.error, 22);
        } else {
            dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
            foot1 = list.size().toString() + " contacts" + (c.sendPos ? (c.fix == null ? " - no GPS" : " - sent " + c.sent.toString()) : " - send off");
        }
        dc.drawText(w / 2, foot, font, foot1, Graphics.TEXT_JUSTIFY_CENTER);
    }

    // friend circle, hostile diamond, neutral square, unknown ring (shapes also work on b/w screens)
    function marker(dc, kind, x, y, s) {
        dc.setColor(kindColor(kind), Graphics.COLOR_TRANSPARENT);
        if ("h".equals(kind)) {
            dc.fillPolygon([[x, y - s - 1], [x + s + 1, y], [x, y + s + 1], [x - s - 1, y]]);
        } else if ("n".equals(kind)) {
            dc.fillRectangle(x - s, y - s, 2 * s, 2 * s);
        } else if ("f".equals(kind)) {
            dc.fillCircle(x, y, s);
        } else {
            dc.setPenWidth(2);
            dc.drawCircle(x, y, s);
            dc.setPenWidth(1);
        }
    }

    function kindColor(kind) {
        if ("f".equals(kind)) {
            return COLOR_FRIEND;
        }
        if ("h".equals(kind)) {
            return COLOR_HOSTILE;
        }
        if ("n".equals(kind)) {
            return COLOR_NEUTRAL;
        }
        return COLOR_UNKNOWN;
    }

    function linkColor(c) {
        var ln = c.data == null ? null : c.data["ln"];
        if ("connected".equals(ln)) {
            return COLOR_NEUTRAL;
        }
        return "error".equals(ln) ? COLOR_HOSTILE : COLOR_UNKNOWN;
    }
}

function dist(m) {
    if (m == null) {
        return "?";
    }
    var v = m.toFloat();
    if (v < 1000) {
        return v.toNumber().toString() + " m";
    }
    return (v < 10000 ? (v / 1000).format("%.1f") : (v / 1000).toNumber().toString()) + " km";
}

function dir(b) {
    if (b == null) {
        return "";
    }
    return DIRS[((b.toFloat() + 22.5) / 45).toNumber() % 8];
}

function short(s, n) {
    if (s == null) {
        return "";
    }
    s = s.toString();
    return s.length() > n ? s.substring(0, n) : s;
}
