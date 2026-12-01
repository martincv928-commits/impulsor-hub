#!/usr/bin/env python3
"""Integra al proyecto Android generado por Capacitor: atajo del ícono, enlace mirador://, mosaico, widget y burbuja.
Falla (código 1) si algo esperado no está en el manifiesto, para que el APK nunca salga a medias sin que se note."""
import re, sys
p = 'android/app/src/main/AndroidManifest.xml'
s = open(p, encoding='utf-8').read()

def una_vez(patron, nuevo, txt, nombre):
    if not re.search(patron, txt, re.S):
        sys.exit(f'No se encontró {nombre} en el manifiesto; revisa la plantilla de Capacitor.')
    return re.sub(patron, nuevo, txt, count=1, flags=re.S)

# 1) MainActivity: atajo estático y enlace mirador://
filtro = ('<intent-filter>\n                <action android:name="android.intent.action.VIEW" />\n'
          '                <category android:name="android.intent.category.DEFAULT" />\n'
          '                <category android:name="android.intent.category.BROWSABLE" />\n'
          '                <data android:scheme="mirador" />\n            </intent-filter>\n'
          '            <meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts" />\n\n        </activity>')
s = una_vez(r'</activity>', filtro, s, '</activity>')

# 2) Burbuja, mosaico y widget (antes de </application>)
extra = '''
        <activity
            android:name=".BubbleActivity"
            android:allowEmbedded="true"
            android:resizeableActivity="true"
            android:documentLaunchMode="always"
            android:exported="false"
            android:label="Mirador"
            android:theme="@style/AppTheme.NoActionBar"
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation|density" />

        <service
            android:name=".PreguntarTile"
            android:exported="true"
            android:icon="@drawable/ic_mosaico"
            android:label="@string/mosaico_preguntar"
            android:permission="android.permission.BIND_QUICK_SETTINGS_TILE">
            <intent-filter>
                <action android:name="android.service.quicksettings.action.QS_TILE" />
            </intent-filter>
        </service>

        <service android:name=".EscuchaService" android:exported="false" android:foregroundServiceType="microphone" />

        <receiver android:name=".PreguntarWidget" android:exported="true" android:label="Preguntar a Mirador">
            <intent-filter>
                <action android:name="android.appwidget.action.APPWIDGET_UPDATE" />
            </intent-filter>
            <meta-data android:name="android.appwidget.provider" android:resource="@xml/preguntar_widget_info" />
        </receiver>
    </application>'''
s = una_vez(r'</application>', extra, s, '</application>')

# 2b) Permisos de la palabra de activación (escucha en segundo plano)
for perm in ['RECORD_AUDIO', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MICROPHONE', 'USE_FULL_SCREEN_INTENT', 'SYSTEM_ALERT_WINDOW', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS']:
    if perm not in s:
        s = una_vez(r'</manifest>', f'    <uses-permission android:name="android.permission.{perm}" />\n</manifest>', s, '</manifest>')
if 'android.speech.RecognitionService' not in s:
    s = una_vez(r'</manifest>', '    <queries><intent><action android:name="android.speech.RecognitionService" /></intent></queries>\n</manifest>', s, '</manifest>')

# 3) Permiso para publicar la burbuja (Android 13+)
if 'POST_NOTIFICATIONS' not in s:
    s = una_vez(r'</manifest>', '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />\n</manifest>', s, '</manifest>')
open(p, 'w', encoding='utf-8').write(s)
print('Manifiesto con atajo, mirador://, burbuja, mosaico y widget.')
