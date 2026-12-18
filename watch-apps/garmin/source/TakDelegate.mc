// Buttons and touch: select/tap switches radar <-> list, up/down zooms (radar) or scrolls (list),
// menu (hold up / hold screen) opens status and send settings, back leaves the app.
import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

class TakDelegate extends WatchUi.BehaviorDelegate {
    hidden var view;

    function initialize(v) {
        BehaviorDelegate.initialize();
        view = v;
    }

    function onSelect() {
        view.toggleMode();
        return true;
    }

    function onNextPage() {
        view.next();
        return true;
    }

    function onPreviousPage() {
        view.prev();
        return true;
    }

    function onMenu() {
        openMenu(view);
        return true;
    }

    function onHold(evt) {
        openMenu(view);
        return true;
    }
}

function openMenu(view) {
    var c = getClient();
    var menu = new WatchUi.Menu2({ :title => "TAKweb" });
    menu.addItem(new WatchUi.MenuItem("Status", c.status.equals("") ? "-" : c.status, :status, {}));
    menu.addItem(new WatchUi.ToggleMenuItem("Send position", null, :send, c.sendPos, {}));
    menu.addItem(new WatchUi.MenuItem("Interval", c.interval.toString() + " s", :interval, {}));
    menu.addItem(new WatchUi.ToggleMenuItem("Map", "base map, KMZ, missions", :map, c.showMap, {}));
    menu.addItem(new WatchUi.ToggleMenuItem("Heading up", null, :headup, view.headUp, {}));
    menu.addItem(new WatchUi.MenuItem("Clear markers", "markers, drawings", :clear, {}));
    WatchUi.pushView(menu, new TakMenuDelegate(view), WatchUi.SLIDE_UP);
}

class TakMenuDelegate extends WatchUi.Menu2InputDelegate {
    hidden var view;

    function initialize(v) {
        Menu2InputDelegate.initialize();
        view = v;
    }

    function onSelect(item) {
        var c = getClient();
        var id = item.getId();
        if (id == :send) {
            c.sendPos = item.isEnabled();
            Application.Properties.setValue("sendPos", c.sendPos);
        } else if (id == :map) {
            c.setShowMap(item.isEnabled());
        } else if (id == :headup) {
            view.headUp = item.isEnabled();
        } else if (id == :interval) {
            c.interval = c.interval < 30 ? 30 : (c.interval < 60 ? 60 : 10);
            Application.Properties.setValue("interval", c.interval);
            item.setSubLabel(c.interval.toString() + " s");
        } else if (id == :clear) {
            WatchUi.pushView(new WatchUi.Confirmation("Clear all markers and drawings on this watch?"), new TakClearDelegate(), WatchUi.SLIDE_LEFT);
        } else if (id == :status) {
            var sm = new WatchUi.Menu2({ :title => "Status" });
            var list = c.statuses();
            for (var i = 0; i < list.size(); i++) {
                sm.addItem(new WatchUi.MenuItem(list[i], null, list[i], {}));
            }
            sm.addItem(new WatchUi.MenuItem("(none)", null, "", {}));
            WatchUi.pushView(sm, new TakStatusDelegate(item), WatchUi.SLIDE_LEFT);
        }
        WatchUi.requestUpdate();
    }
}

class TakStatusDelegate extends WatchUi.Menu2InputDelegate {
    hidden var parentItem;

    function initialize(p) {
        Menu2InputDelegate.initialize();
        parentItem = p;
    }

    function onSelect(item) {
        var s = item.getId();
        getClient().setStatus(s);
        parentItem.setSubLabel(s.equals("") ? "-" : s);
        WatchUi.popView(WatchUi.SLIDE_RIGHT);
    }
}

class TakClearDelegate extends WatchUi.ConfirmationDelegate {
    function initialize() {
        ConfirmationDelegate.initialize();
    }

    function onResponse(response as WatchUi.Confirm) as Boolean {
        if (response == WatchUi.CONFIRM_YES) {
            getClient().clearMarkers();
        }
        return true;
    }
}
