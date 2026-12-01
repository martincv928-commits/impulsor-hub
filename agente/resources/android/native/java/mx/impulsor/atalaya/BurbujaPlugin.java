package mx.impulsor.atalaya;

import android.Manifest;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "Burbuja",
    permissions = { @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notificaciones") }
)
public class BurbujaPlugin extends Plugin {

    private boolean falta() {
        return Build.VERSION.SDK_INT >= 33 && getPermissionState("notificaciones") != PermissionState.GRANTED;
    }

    @PluginMethod
    public void mostrar(PluginCall call) {
        if (falta()) {
            requestPermissionForAlias("notificaciones", call, "tras");
            return;
        }
        ejecutar(call);
    }

    @PermissionCallback
    private void tras(PluginCall call) {
        if (falta()) {
            call.reject("Permite las notificaciones a Mirador para usar la burbuja.");
            return;
        }
        ejecutar(call);
    }

    private void ejecutar(PluginCall call) {
        boolean ok = BurbujaHelper.mostrar(getContext());
        JSObject r = new JSObject();
        r.put("ok", ok);
        r.put("motivo", ok ? "" : "La burbuja requiere Android 11 o más nuevo.");
        call.resolve(r);
    }

    @PluginMethod
    public void ocultar(PluginCall call) {
        BurbujaHelper.ocultar(getContext());
        call.resolve();
    }
}
