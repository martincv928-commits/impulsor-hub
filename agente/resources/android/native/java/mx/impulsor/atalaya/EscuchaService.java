package mx.impulsor.atalaya;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Locale;

/** Escucha en segundo plano esperando la palabra "Mirador" (reconocimiento de voz del teléfono; no se envía audio a Mirador).
 *  Al oírla, abre la app en modo manos libres. Se pausa mientras la app está abierta y se reanuda al salir. */
public class EscuchaService extends Service {
    static final String CANAL = "mirador_escucha", CANAL_AVISO = "mirador_aviso";
    static final int ID = 4108, ID_AVISO = 4109;
    static volatile EscuchaService instancia;
    static volatile boolean activo = false;

    private final Handler h = new Handler(Looper.getMainLooper());
    private SpeechRecognizer rec;
    private String ultimo = null;
    private final Runnable disparo = () -> { if (ultimo != null) detectado(ultimo); };
    private boolean escuchando = false, pausado = false, silenciado = false;

    public static void iniciar(Context c) {
        Intent i = new Intent(c, EscuchaService.class);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }
    public static void detener(Context c) { activo = false; c.stopService(new Intent(c, EscuchaService.class)); }
    public static void pausa() { EscuchaService s = instancia; if (s != null) s.h.post(s::pausar); }
    public static void reanuda() { EscuchaService s = instancia; if (s != null) s.h.post(s::reanudar); }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        instancia = this; activo = true;
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CANAL, "Escuchando “Mirador”", NotificationManager.IMPORTANCE_LOW));
        NotificationChannel aviso = new NotificationChannel(CANAL_AVISO, "Abrir Mirador por voz", NotificationManager.IMPORTANCE_HIGH);
        nm.createNotificationChannel(aviso);
        Intent abrir = new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 1, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        abrirPi = pi;
        Notification n = new Notification.Builder(this, CANAL)
                .setSmallIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
                .setContentTitle("Mirador está esperando tu voz")
                .setContentText("Di “Mirador” para empezar. Toca para abrir la app.")
                .setContentIntent(pi).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE); else startForeground(ID, n);
        if (!pausado) h.postDelayed(this::empezar, 400);
        return START_STICKY;
    }

    @Override public void onDestroy() {
        h.removeCallbacksAndMessages(null); parar(); desilenciar();
        if (instancia == this) instancia = null;
        super.onDestroy();
    }

    private PendingIntent abrirPi;
    private String estado = "";
    /** Muestra en la notificación fija qué está pasando (sirve para diagnosticar si no reacciona). */
    private void estado(String e) {
        if (e.equals(estado)) return; estado = e;
        try {
            Notification n = new Notification.Builder(this, CANAL)
                    .setSmallIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
                    .setContentTitle("Mirador está esperando tu voz")
                    .setContentText(e).setStyle(new Notification.BigTextStyle().bigText("Di “Mirador” y tu pregunta.\n" + e))
                    .setContentIntent(abrirPi).setOngoing(true).setOnlyAlertOnce(true).build();
            getSystemService(NotificationManager.class).notify(ID, n);
        } catch (Exception x) { /* sólo informativo */ }
    }

    private void pausar() { pausado = true; ultimo = null; h.removeCallbacksAndMessages(null); parar(); desilenciar(); }
    private void reanudar() { if (!activo || !pausado) return; pausado = false; h.postDelayed(this::empezar, 600); }

    private void parar() {
        escuchando = false;
        if (rec != null) { try { rec.cancel(); rec.destroy(); } catch (Exception e) { /* ya cerrado */ } rec = null; }
    }

    /** Evita el “pip” del reconocedor cada pocos segundos, pero sólo si no suena música. */
    private void silenciar() {
        if (silenciado) return;
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am != null && !am.isMusicActive()) { am.adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_MUTE, 0); silenciado = true; }
        } catch (Exception e) { /* sin permiso (No molestar): se escucha el pip */ }
    }
    private void desilenciar() {
        if (!silenciado) return;
        try { ((AudioManager) getSystemService(Context.AUDIO_SERVICE)).adjustStreamVolume(AudioManager.STREAM_MUSIC, AudioManager.ADJUST_UNMUTE, 0); } catch (Exception e) { /* nada */ }
        silenciado = false;
    }

    private void empezar() {
        if (!activo || pausado || escuchando) return;
        if (!SpeechRecognizer.isRecognitionAvailable(this)) { estado("Este teléfono no tiene reconocimiento de voz disponible."); reintentar(5000); return; }
        try {
            parar(); silenciar();
            rec = SpeechRecognizer.createSpeechRecognizer(this);
            rec.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle b) { estado("Escuchando…"); }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float v) {}
                @Override public void onBufferReceived(byte[] b) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onEvent(int t, Bundle b) {}
                @Override public void onPartialResults(Bundle b) {
                    // Oyó la palabra: se espera a que termines la frase (o 2.5 s) para tomar también lo que pidas en la misma frase.
                    java.util.List<String> pr = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION); if (pr != null && !pr.isEmpty()) estado("Oí: “" + pr.get(0) + "”");
                    String t = conPalabra(b);
                    if (t != null) { ultimo = t; h.removeCallbacks(disparo); h.postDelayed(disparo, 2500); }
                }
                @Override public void onResults(Bundle b) {
                    String t = conPalabra(b);
                    if (t != null) { h.removeCallbacks(disparo); detectado(t); } else if (ultimo != null) { h.removeCallbacks(disparo); detectado(ultimo); } else reintentar(250);
                }
                @Override public void onError(int e) {
                    escuchando = false;
                    if (e != SpeechRecognizer.ERROR_NO_MATCH && e != SpeechRecognizer.ERROR_SPEECH_TIMEOUT) estado("Error del reconocedor (código " + e + "). Reintentando…");
                    if (e == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) { estado("Falta el permiso de micrófono."); activo = false; stopSelf(); return; }
                    reintentar(e == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || e == SpeechRecognizer.ERROR_CLIENT ? 1500 : 300);
                }
            });
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-MX")
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                    .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            escuchando = true; rec.startListening(i); estado("Escuchando…");
        } catch (Exception e) { escuchando = false; reintentar(2000); }
    }

    private void reintentar(long ms) { escuchando = false; if (activo && !pausado) h.postDelayed(this::empezar, ms); }

    private static String limpia(String s) { return Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT); }

    private String conPalabra(Bundle b) {
        ArrayList<String> r = b == null ? null : b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (r == null) return null;
        for (String t : r) if (limpia(t).contains("mirador")) return t;
        return null;
    }

    /** Lo que se dijo después de "Mirador" (vacío si sólo dijo la palabra). */
    private static String comando(String t) {
        String x = limpia(t); int i = x.lastIndexOf("mirador");
        if (i < 0) return "";
        return x.substring(i + 7).replaceAll("^[\\s,.:;¿?¡!]+|[\\s]+$", "");
    }

    private void detectado(String frase) {
        ultimo = null; pausar();
        String cmd = comando(frase);
        Intent abrir = new Intent(this, MainActivity.class).setAction(Intent.ACTION_VIEW).setData(Uri.parse(cmd.length() >= 4 ? "mirador://preguntar?q=" + Uri.encode(cmd.length() > 300 ? cmd.substring(0, 300) : cmd) : "mirador://preguntar"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        // Con permiso de “mostrar sobre otras apps” se abre directo; si no, la notificación a pantalla completa (pantalla bloqueada) o un toque.
        boolean sobre = Build.VERSION.SDK_INT < 23 || android.provider.Settings.canDrawOverlays(this);
        if (!sobre) estado("Se abre sola sólo si activas: Ajustes → Apps → Mirador → “Mostrarse sobre otras apps”.");
        android.view.View marca = null; android.view.WindowManager wm = null;
        if (sobre) {
            // Android deja abrir una pantalla desde segundo plano si la app tiene una ventana visible: se pone una de 1 píxel un instante.
            try {
                wm = (android.view.WindowManager) getSystemService(Context.WINDOW_SERVICE);
                marca = new android.view.View(this);
                android.view.WindowManager.LayoutParams lp = new android.view.WindowManager.LayoutParams(1, 1,
                        android.view.WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                        android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE,
                        android.graphics.PixelFormat.TRANSLUCENT);
                wm.addView(marca, lp);
            } catch (Exception e) { marca = null; }
        }
        try { startActivity(abrir); } catch (Exception e) { /* se usa la notificación */ }
        if (marca != null) { final android.view.View m = marca; final android.view.WindowManager w = wm; h.postDelayed(() -> { try { w.removeView(m); } catch (Exception e) { /* ya quitada */ } }, 4000); }
        PendingIntent pi = PendingIntent.getActivity(this, 2, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, CANAL_AVISO)
                .setSmallIcon(Icon.createWithResource(this, R.mipmap.ic_launcher))
                .setContentTitle("Mirador").setContentText(cmd.length() >= 4 ? "Te escuché: toca para ver la respuesta." : "Te escuché. Toca para hablar.")
                .setCategory(Notification.CATEGORY_CALL).setFullScreenIntent(pi, true).setContentIntent(pi).setAutoCancel(true).setTimeoutAfter(15000).build();
        getSystemService(NotificationManager.class).notify(ID_AVISO, n);
    }
}
