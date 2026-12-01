package mx.impulsor.atalaya;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;

import android.app.Person;

/** Publica una notificación de conversación con burbuja (Android 11+). El usuario puede cerrarla y volver a activarla desde la app. */
public final class BurbujaHelper {
    private static final String CANAL = "mirador_burbuja";
    private static final String ATAJO = "mirador_chat";
    private static final int ID = 4107;

    private BurbujaHelper() {}

    public static boolean mostrar(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return false;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return false;
        NotificationChannel canal = new NotificationChannel(CANAL, "Burbuja de Mirador", NotificationManager.IMPORTANCE_HIGH);
        canal.setAllowBubbles(true);
        canal.setShowBadge(false);
        nm.createNotificationChannel(canal);

        Icon icono = Icon.createWithResource(c, R.mipmap.ic_launcher);
        Person mirador = new Person.Builder().setName("Mirador").setIcon(icono).setImportant(true).build();

        Intent abrir = new Intent(c, MainActivity.class).setAction(Intent.ACTION_VIEW).setData(Uri.parse("mirador://preguntar"));
        ShortcutInfo atajo = new ShortcutInfo.Builder(c, ATAJO)
                .setLongLived(true)
                .setShortLabel("Mirador")
                .setIcon(icono)
                .setPerson(mirador)
                .setIntent(abrir)
                .build();
        ShortcutManager sm = c.getSystemService(ShortcutManager.class);
        if (sm != null) sm.pushDynamicShortcut(atajo);

        Intent burbuja = new Intent(c, BubbleActivity.class).setAction(Intent.ACTION_VIEW).setData(Uri.parse("mirador://mini"));
        PendingIntent pi = PendingIntent.getActivity(c, 0, burbuja, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);

        Notification.BubbleMetadata meta = new Notification.BubbleMetadata.Builder(pi, icono)
                .setDesiredHeight(640)
                .setAutoExpandBubble(true)
                .setSuppressNotification(true)
                .build();

        Notification.MessagingStyle estilo = new Notification.MessagingStyle(mirador)
                .addMessage("Toca para preguntarle a Mirador", System.currentTimeMillis(), mirador);

        Notification n = new Notification.Builder(c, CANAL)
                .setSmallIcon(icono)
                .setContentTitle("Mirador")
                .setContentText("Toca para preguntarle a Mirador")
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setShortcutId(ATAJO)
                .setStyle(estilo)
                .setBubbleMetadata(meta)
                .setOngoing(false)
                .build();
        nm.notify(ID, n);
        // Si el sistema no permite burbujas para Mirador, abre directo esa pantalla de ajustes.
        if (Build.VERSION.SDK_INT >= 31 && !nm.areBubblesAllowed()) {
            try {
                Intent aj = new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS)
                        .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, c.getPackageName())
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(aj);
            } catch (Exception e) { /* sin pantalla: el usuario lo activa a mano */ }
        }
        return true;
    }

    public static void ocultar(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(ID);
    }
}
