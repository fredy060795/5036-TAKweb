// TAKweb Watch for Garmin – entry point.
// The TAKweb server holds the TAK connection for the watch; this app only talks to its watch API
// (GET /api/watch/state?lite=1, POST /api/watch/pos) through the paired phone (Garmin Connect app).
import Toybox.Application;
import Toybox.Lang;
import Toybox.WatchUi;

class TakWatchApp extends Application.AppBase {
    var client = null;

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state) {
        client = new TakClient();
        client.start();
    }

    function onStop(state) {
        if (client != null) {
            client.stop();
        }
    }

    function getInitialView() {
        var view = new TakView();
        return [view, new TakDelegate(view)];
    }

    // watch link / interval changed in the Garmin Connect app
    function onSettingsChanged() {
        if (client != null) {
            client.configure();
        }
        WatchUi.requestUpdate();
    }
}

function getClient() {
    return Application.getApp().client;
}
