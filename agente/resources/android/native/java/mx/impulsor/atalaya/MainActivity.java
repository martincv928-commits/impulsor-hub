package mx.impulsor.atalaya;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BurbujaPlugin.class);
        registerPlugin(EscuchaPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
