// Radar (friend/foe around me, distance rings) and list (nearest first) of the TAK contacts.
import Toybox.Activity;
import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Math;
import Toybox.System;
import Toybox.WatchUi;

const RANGES = [100, 250, 500, 1000, 2000, 5000, 10000, 25000, 50000];
const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

// MIL-STD-2525 / APP-6 fill colours: friend crystal blue, hostile red, neutral bamboo green, unknown light yellow
const COLOR_FRIEND = 0x80E0FF;
const COLOR_HOSTILE = 0xFF8080;
const COLOR_NEUTRAL = 0xAAFFAA;
const COLOR_UNKNOWN = 0xFFFF80;

class TakView extends WatchUi.View {
    var mode = 0;        // 0 radar, 1 list
    var rangeIdx = 2;    // 500 m
    var scroll = 0;
    var headUp = false;  // rotate the radar with the walking direction
    hidden var rows = 4;
    hidden var labels = [];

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
        // the map picture: the client asks the server for this scale and size
        var mpp = range.toFloat() / r;
        c.wantMpp = mpp;
        c.wantSize = w > h ? w : h;
        var img = c.showMap && c.mapImg != null && !otherScale(c.mapImgMpp, mpp);
        var rot = 0.0;
        if (headUp && !img) { // the picture is north up
            var ai = Activity.getActivityInfo();
            if (ai != null && ai.currentHeading != null) {
                rot = Math.toDegrees(ai.currentHeading);
            }
        }
        var fh = dc.getFontHeight(Graphics.FONT_XTINY);
        labels = [];

        // map picture under everything, moved by my own GPS since it was made
        if (img) {
            var bmp = c.mapImg;
            var ox = 0.0;
            var oy = 0.0;
            if (c.fix != null && c.mapImgLat != null) {
                ox = (c.fix[1] - c.mapImgLon) * 111320.0 * Math.cos(Math.toRadians(c.mapImgLat)) / mpp;
                oy = (c.fix[0] - c.mapImgLat) * 110540.0 / mpp;
            }
            dc.drawBitmap((cx - bmp.getWidth() / 2 - ox).toNumber(), (cy - bmp.getHeight() / 2 + oy).toNumber(), bmp);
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

        // map content (mission KML/KMZ, data packages, drawings) under everything else
        if (c.showMap && c.mapData != null) {
            drawMap(dc, c, cx, cy, r, range, rot, img);
        }

        // me
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.fillPolygon([[cx, cy - 6], [cx - 4, cy + 4], [cx + 4, cy + 4]]);

        // contacts, farthest first so the nearest stay on top; labels only where they do not overlap
        var list = contacts();
        var pos = new [list.size()];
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
                pos[i] = [x, y];
            }
        }
        // nearest first get their names
        for (var i = 0; i < list.size() && i < 6; i++) {
            if (pos[i] != null) {
                label(dc, short(list[i]["n"], 7), pos[i][0], pos[i][1] + 7, Graphics.COLOR_LT_GRAY);
            }
        }

        // range at the top, link state as a dot next to it
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_TRANSPARENT);
        dc.drawText(cx, 4, Graphics.FONT_XTINY, dist(range), Graphics.TEXT_JUSTIFY_CENTER);
        dc.setColor(linkColor(c), Graphics.COLOR_TRANSPARENT);
        dc.fillCircle(cx + dc.getTextWidthInPixels(dist(range), Graphics.FONT_XTINY) / 2 + 6, 4 + fh / 2, 3);

        // nearest hostile (else nearest contact) at the bottom, short enough for round screens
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
            bottom = short(c.error, 16);
        } else if (c.data != null && c.data["ln"] != null && !"connected".equals(c.data["ln"])) {
            // the server has no TAK connection for this watch (yet): say why instead of an empty radar
            dc.setColor(linkColor(c), Graphics.COLOR_TRANSPARENT);
            bottom = short("TAK: " + c.data["lm"], 16);
        } else if (near != null && near["d"] != null) {
            dc.setColor(kindColor(near["k"]), Graphics.COLOR_TRANSPARENT);
            bottom = short(near["n"], 7) + " " + dist(near["d"]) + " " + dir(near["b"]);
        } else {
            dc.setColor(Graphics.COLOR_LT_GRAY, Graphics.COLOR_TRANSPARENT);
            bottom = c.fix == null ? "no GPS yet" : "no contacts";
        }
        dc.drawText(cx, h - 2 * fh - 2, Graphics.FONT_XTINY, bottom, Graphics.TEXT_JUSTIFY_CENTER);
    }

    // map features: x/y in metres from the server's reference point; moved by my own GPS since then
    // img: the map picture has the lines and areas – only the points (symbols with names) here
    function drawMap(dc, c, cx, cy, r, range, rot, img) {
        var m = c.mapData;
        var f = m["f"];
        var ref = m["ref"];
        if (!(f instanceof Array) || !(ref instanceof Array) || ref.size() < 2) {
            return;
        }
        var ox = 0.0;
        var oy = 0.0;
        if (c.fix != null) {
            var lat0 = ref[0].toFloat();
            ox = (c.fix[1] - ref[1].toFloat()) * 111320.0 * Math.cos(Math.toRadians(lat0));
            oy = (c.fix[0] - lat0) * 110540.0;
        }
        var k = r.toFloat() / range;
        var th = Math.toRadians(rot);
        var cs = Math.cos(th);
        var sn = Math.sin(th);
        var lim = r * 1.6;
        dc.setPenWidth(2);
        for (var i = 0; i < f.size(); i++) {
            var g = f[i];
            var p = g["p"];
            if (!(p instanceof Array) || p.size() < 2 || (img && !"p".equals(g["t"]))) {
                continue;
            }
            var col = g["c"] == null ? 0xBBBBBB : g["c"];
            if (col == 0) {
                col = 0xBBBBBB; // black lines would vanish on the black screen
            }
            var n = p.size() / 2;
            var px = 0.0;
            var py = 0.0;
            var fx = 0.0;
            var fy = 0.0;
            for (var j = 0; j < n; j++) {
                var x = p[2 * j].toFloat() - ox;
                var y = p[2 * j + 1].toFloat() - oy;
                var sx = cx + (x * cs - y * sn) * k;
                var sy = cy - (x * sn + y * cs) * k;
                if (j == 0) {
                    fx = sx;
                    fy = sy;
                } else if (!(far(px, py, cx, cy, lim) && far(sx, sy, cx, cy, lim))) {
                    dc.setColor(col, Graphics.COLOR_TRANSPARENT);
                    dc.drawLine(px, py, sx, sy);
                }
                px = sx;
                py = sy;
            }
            if ("a".equals(g["t"]) && n > 2 && !(far(px, py, cx, cy, lim) && far(fx, fy, cx, cy, lim))) {
                dc.setColor(col, Graphics.COLOR_TRANSPARENT);
                dc.drawLine(px, py, fx, fy);
            }
            if ("p".equals(g["t"]) && !far(fx, fy, cx, cy, r)) {
                if (g["k"] != null) {
                    marker(dc, g["k"], fx, fy, 4);
                } else {
                    dc.setColor(col, Graphics.COLOR_TRANSPARENT);
                    dc.fillCircle(fx, fy, 3);
                }
                label(dc, short(g["n"], 7), fx, fy + 5, img ? Graphics.COLOR_LT_GRAY : Graphics.COLOR_DK_GRAY);
            }
        }
        dc.setPenWidth(1);
    }

    function far(x, y, cx, cy, lim) {
        return x - cx > lim || cx - x > lim || y - cy > lim || cy - y > lim;
    }

    // a small name under a marker, left out where it would cover another label
    function label(dc, text, x, y, color) {
        if (text.equals("")) {
            return;
        }
        var tw = dc.getTextWidthInPixels(text, Graphics.FONT_XTINY);
        var th = dc.getFontHeight(Graphics.FONT_XTINY);
        var x0 = x - tw / 2;
        for (var i = 0; i < labels.size(); i++) {
            var b = labels[i];
            if (x0 < b[0] + b[2] && x0 + tw > b[0] && y < b[1] + b[3] && y + th > b[1]) {
                return;
            }
        }
        labels.add([x0, y, tw, th]);
        dc.setColor(color, Graphics.COLOR_TRANSPARENT);
        dc.drawText(x, y, Graphics.FONT_XTINY, text, Graphics.TEXT_JUSTIFY_CENTER);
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
            // short for round screens: "5 ct  GPS 3  map 12"
            foot1 = list.size().toString() + " ct" + (c.sendPos ? (c.fix == null ? "  no GPS" : "  sent " + c.sent.toString()) : "  send off");
            if (c.showMap) {
                var md = c.mapData;
                if (c.mapImgErr == 409 || (md != null && md["ref"] == null)) {
                    foot1 = foot1 + "  map: no pos";
                } else if (c.mapImgErr != 0) {
                    foot1 = foot1 + "  map err " + c.mapImgErr.toString();
                } else if (c.mapImg != null) {
                    foot1 = foot1 + "  map ok";
                } else {
                    foot1 = foot1 + "  map ..";
                }
            }
        }
        dc.drawText(w / 2, foot, font, foot1, Graphics.TEXT_JUSTIFY_CENTER);
    }

    // frames as in MIL-STD-2525 / APP-6: friend rectangle, hostile diamond, neutral square, unknown quatrefoil,
    // in the standard fill colours with a dark frame (shapes also tell them apart on black-and-white screens)
    function marker(dc, kind, x, y, s) {
        var col = kindColor(kind);
        if ("f".equals(kind)) {
            var fw = (s * 3) / 2;
            dc.setColor(col, Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(x - fw, y - s, 2 * fw + 1, 2 * s + 1);
            dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
            dc.drawRectangle(x - fw, y - s, 2 * fw + 1, 2 * s + 1);
        } else if ("h".equals(kind)) {
            var d = s + 2;
            var pts = [[x, y - d], [x + d, y], [x, y + d], [x - d, y]];
            dc.setColor(col, Graphics.COLOR_TRANSPARENT);
            dc.fillPolygon(pts);
            dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
            dc.drawLine(x, y - d, x + d, y);
            dc.drawLine(x + d, y, x, y + d);
            dc.drawLine(x, y + d, x - d, y);
            dc.drawLine(x - d, y, x, y - d);
        } else if ("n".equals(kind)) {
            dc.setColor(col, Graphics.COLOR_TRANSPARENT);
            dc.fillRectangle(x - s, y - s, 2 * s + 1, 2 * s + 1);
            dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
            dc.drawRectangle(x - s, y - s, 2 * s + 1, 2 * s + 1);
        } else {
            // quatrefoil: four overlapping circles
            var q = (s * 3) / 5;
            var o = s - q + 1;
            dc.setColor(Graphics.COLOR_BLACK, Graphics.COLOR_TRANSPARENT);
            dc.fillCircle(x, y - o, q + 1);
            dc.fillCircle(x, y + o, q + 1);
            dc.fillCircle(x - o, y, q + 1);
            dc.fillCircle(x + o, y, q + 1);
            dc.setColor(col, Graphics.COLOR_TRANSPARENT);
            dc.fillCircle(x, y - o, q);
            dc.fillCircle(x, y + o, q);
            dc.fillCircle(x - o, y, q);
            dc.fillCircle(x + o, y, q);
            dc.fillCircle(x, y, q);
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
