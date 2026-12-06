# LG Remote Android (Capacitor + Kotlin)

Versão Android standalone (APK) do controle remoto para TVs **LG webOS**, derivada da branch `main`.
Não requer servidor Python nem computador ligado: o aplicativo fala diretamente com a TV pela rede Wi-Fi (`wss://IP:3001` e UDP porta 9 para Wake-on-LAN).

## Como funciona

- **Frontend (`www/`):** interface dark responsiva rodando na WebView do Capacitor com modal de configuração de IP/MAC, sincronização de estado, slider de volume, botões coloridos, Trackpad Magic Remote, teclado numérico (`0`–`9`) e seletor de digitação (**Texto** / **Teclado ao vivo**).
- **Plugin Nativo (`LGWebOSPlugin.kt` + `LGWebOSClient.kt`):**
  - Abre conexão `wss://TV_IP:3001` com `OkHttp` aceitando o certificado autoassinado da TV.
  - Realiza pareamento via `HANDSHAKE` (incluindo `CONTROL_TV_SCREEN`, sem bloco `signed`) e salva o `client-key`, `tv_ip` e `tv_mac` no `SharedPreferences`.
  - Dispara pacote mágico **Wake-on-LAN** nativamente via `DatagramSocket` UDP na porta 9.

## Como baixar / gerar o APK

### Opção 1: Via GitHub Actions (na nuvem, sem Android Studio)

1. Acesse a aba **Actions** deste repositório no GitHub.
2. Selecione o workflow **Build Android APK** (executado automaticamente a cada push na branch `android-apk`, ou manualmente em **Run workflow**).
3. Ao finalizar, baixe o artefato **`lg-remote-debug-apk`** contendo o `app-debug.apk` e instale no celular Android.

### Opção 2: Compilar localmente (com Android SDK instalado)

```bash
npm install
npx cap sync android
cd android
./gradlew assembleDebug
```

O APK será gerado em `android/app/build/outputs/apk/debug/app-debug.apk`.

## Uso no celular

1. Abra o aplicativo **LG Remote** conectado na mesma rede Wi-Fi da TV.
2. Na primeira execução, informe o **IP** e o **MAC** da TV na tela de configurações (ícone de engrenagem no canto superior direito).
3. Com a TV ligada, pressione qualquer comando e aceite o pedido de pareamento na tela da TV com o controle físico.
4. Para ligar a TV via Wake-on-LAN quando estiver em standby, certifique-se de ativar **Ligar via Wi-Fi / Dispositivos Móveis** nas configurações da TV LG.
