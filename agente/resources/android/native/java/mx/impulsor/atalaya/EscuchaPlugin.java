package mx.impulsor.atalaya;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "Escucha",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microfono"),
        @Permission(strings = { Manifest.permission.POST_NOTIFICATIONS }, alias = "notificaciones")
    }
)
public class EscuchaPlugin extends Plugin {

    private boolean faltan() {
        boolean mic = getPermissionState("microfono") != PermissionState.GRANTED;
        boolean not = Build.VERSION.SDK_INT >= 33 && getPermissionState("notificaciones") != PermissionState.GRANTED;
        return mic || not;
    }

    @PluginMethod
    public void activar(PluginCall call) {
        if (faltan()) { requestPermissionForAliases(new String[] { "microfono", "notificaciones" }, call, "tras"); return; }
        iniciar(call);
    }

    @PermissionCallback
    private void tras(PluginCall call) {
        if (faltan()) { call.reject("Permite el micrófono y las notificaciones a Mirador para usar la palabra de activación."); return; }
        iniciar(call);
    }

    private void iniciar(PluginCall call) {
        try { EscuchaService.iniciar(getContext()); } catch (Exception e) { call.reject("Android no dejó iniciar la escucha: " + e.getMessage()); return; }
        call.resolve(estadoJs());
    }

    private JSObject estadoJs() {
        JSObject r = new JSObject();
        r.put("activo", EscuchaService.activo);
        r.put("sobre", Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(getContext()));
        PowerManager pm = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
        r.put("bateria", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        return r;
    }

    @PluginMethod
    public void desactivar(PluginCall call) { EscuchaService.detener(getContext()); call.resolve(estadoJs()); }

    @PluginMethod
    public void estado(PluginCall call) { call.resolve(estadoJs()); }

    /** Pausa la escucha de fondo mientras la app está abierta (el micrófono lo usa la propia app). */
    @PluginMethod
    public void pausa(PluginCall call) { EscuchaService.pausa(); call.resolve(); }

    @PluginMethod
    public void reanuda(PluginCall call) { EscuchaService.reanuda(); call.resolve(); }

    @PluginMethod
    public void pedirSobre(PluginCall call) { abrir(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName()))); call.resolve(); }

    @PluginMethod
    public void pedirBateria(PluginCall call) { abrir(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getContext().getPackageName()))); call.resolve(); }

    private void abrir(Intent i) { try { i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); getContext().startActivity(i); } catch (Exception e) { /* sin pantalla */ } }

    /** Al salir de la app (se oculta), la escucha de fondo se reanuda sola si estaba activada. */
    @Override protected void handleOnPause() { EscuchaService.reanuda(); }
    @Override protected void handleOnResume() { EscuchaService.pausa(); }
}
