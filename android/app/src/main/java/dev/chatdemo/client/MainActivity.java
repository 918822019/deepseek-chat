package dev.chatdemo.client;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle state) {
        AppUpdatePlugin.prepareStartup(this);
        registerPlugin(ChatFilesPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        super.onCreate(state);
    }
}
