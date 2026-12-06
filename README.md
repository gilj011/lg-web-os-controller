# Controle Remoto Web LG webOS

Controle remoto web leve e responsivo para TVs **LG webOS**, desenvolvido em Python com `aiohttp` e `websockets` utilizando comunicação segura via WebSocket (`wss://IP:3001`) e suporte nativo a **Wake-on-LAN (WoL)**.

Ideal para controlar a TV diretamente pelo navegador no computador ou pelo celular na mesma rede Wi-Fi.

## Funcionalidades

- **Power inteligente (Liga / Desliga):** verifica rapidamente se a TV está online (timeout de 1,5s); se estiver ligada, desliga via webOS (`ssap://system/turnOff`), e se estiver offline, dispara um pacote **Wake-on-LAN** nativo em UDP.
- **Tela Off / On:** apaga ou religa apenas o painel mantendo o áudio ligado (com permissão `CONTROL_TV_SCREEN` e suporte a `tvpower/power/turnOffScreen`, `panelcontroller/setScreenOnOff` e `tv.power/turnOffScreen`).
- **Sincronização de estado em tempo real:** exibe se a TV está **Online / Standby / Tela apagada**, app ou entrada ativa no momento, estado de **Mudo** e barra deslizante de **Volume** sincronizada.
- **Navegação completa:** D-Pad direcional, `OK`, `Voltar`, `Home`, `Menu` (Configurações), `Info`, `Exit` e botões coloridos (`Vermelho`, `Verde`, `Amarelo`, `Azul`) via socket de ponteiro webOS.
- **Trackpad Magic Remote (retrátil):** controle de cursor (`type:move`, `type:click` e `type:scroll`) via WebSocket de baixa latência, compatível com toque no celular e mouse no PC.
- **Canais e Teclado Numérico (retrátil):** `CH +`, `CH -`, `Guia`, `CC`, `SAP` e dígitos `0`–`9`.
- **Áudio e Mídia:** Volume `+/-`, slider de volume (`0`–`100`), `Mudo`, `Play`, `Pause`, `Stop`, `Retroceder` e `Avançar`.
- **Troca rápida de entradas e apps:** `HDMI 1`, `HDMI 2`, `HDMI 3`, `YouTube`, `Netflix`, `Prime Video` e `Stremio`.
- **Digitação flexível (Texto / Teclado ao vivo):** chave seletora para alternar entre envio de texto completo com `Enter` automático ou digitação ao vivo tecla a tecla (`insertText`, `deleteCharacters` e `sendEnterKey`).
- **PWA instalável + `systemd`:** abre como app em tela cheia no celular e pode rodar como serviço em segundo plano no Linux.

## Requisitos

- Python **3.10+**
- TV LG com **webOS** conectada na mesma rede local
- Dependências Python em `requirements.txt`:
  - `aiohttp`
  - `websockets`
  - `python-dotenv`

## Como ativar "Ligar via Wi-Fi / Mobile" na TV LG (Wake-on-LAN)

Para que o botão **Power** consiga ligar a TV quando ela estiver desligada (em standby), ative o Wake-on-LAN nas configurações da TV:

1. Pressione **Configurações** no controle físico da TV e vá em **Todas as Configurações**.
2. Acesse **Geral** → **Dispositivos** → **Dispositivos Externos** *(ou **Conexão** → **Configurações de Conexão de Dispositivo Móvel**, dependendo da versão do webOS)*.
3. Entre em **Ligar TV via Wi-Fi** / **Ligar via Dispositivos Móveis** e ative:
   - **Ligar via Wi-Fi**
   - **Ligar via Bluetooth** *(opcional)*
4. Também certifique-se de que a opção **LG Connect Apps** (ou controle via rede) esteja ativada, se disponível no seu modelo.
5. Anote o **IP** e o **Endereço MAC** da TV em **Geral → Rede → Conexão Wi-Fi / Cabeada**.

> **Nota:** Em alguns modelos LG, após desligar da tomada, é necessário ligar a TV uma vez pelo controle físico antes de o Wake-on-LAN voltar a funcionar.

## Instalação e Execução

1. **Clone o repositório e acesse a pasta:**

   ```bash
   git clone <url-do-repositorio>
   cd controleLG
   ```

2. **Crie e ative o ambiente virtual (`venv`):**

   ```bash
   python3 -m venv .venv
   source .venv/bin/activate
   ```

3. **Instale as dependências:**

   ```bash
   pip install -r requirements.txt
   ```

4. **Configure as variáveis de ambiente:**

   ```bash
   cp .env.example .env
   ```

   Edite o arquivo `.env` com os dados da sua TV:

   ```env
   TV_IP=192.168.100.103
   TV_MAC=AA:BB:CC:DD:EE:FF
   HOST=0.0.0.0
   PORT=8085
   ```

5. **Execute o servidor:**

   ```bash
   python app.py
   ```

   Também é possível informar ou sobrescrever o IP diretamente via CLI:

   ```bash
   python app.py 192.168.100.103
   ```

6. **Acesse no navegador:**
   - No computador: `http://localhost:8085`
   - No celular (mesmo Wi-Fi): `http://<IP-DO-SEU-PC>:8085`

7. **Pareamento inicial:**
   Na primeira conexão com a TV ligada, aparecerá uma solicitação na tela da TV. Aceite com o controle físico — a chave será salva automaticamente em `tv_key.txt` para conexões futuras.

   > **Nota sobre Tela Off:** se você já havia pareado antes da v1.3 e o botão **Tela Off** acusar erro de permissão, apague `tv_key.txt`, reinicie o servidor e aceite o pareamento novamente para liberar a permissão `CONTROL_TV_SCREEN`.

## Instalar no Celular (PWA)

No navegador do celular (Chrome no Android ou Safari no iOS), acesse `http://<IP-DO-SEU-PC>:8085` e selecione **Adicionar à tela inicial** / **Instalar aplicativo** para usar o controle em tela cheia com ícone próprio.

## Rodar em Segundo Plano (`systemd` no Linux)

O arquivo [deploy/lg-remote.service](deploy/lg-remote.service) já traz uma unidade pronta:

1. Ajuste `User`, `WorkingDirectory`, `EnvironmentFile` e `ExecStart` com o caminho real da pasta.
2. Copie e ative o serviço:

   ```bash
   sudo cp deploy/lg-remote.service /etc/systemd/system/lg-remote.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now lg-remote
   ```

3. Acompanhe os logs com:

   ```bash
   journalctl -u lg-remote -f
   ```

## Atalhos de Teclado (Desktop)

Quando o campo de texto não estiver focado, você pode controlar a TV pelo teclado:

| Tecla | Ação |
| --- | --- |
| `↑` `↓` `←` `→` | Navegação direcional (D-Pad) |
| `0`–`9` | Teclado numérico |
| `Enter` | OK / Confirmar |
| `Esc` | Voltar |
| `+` ou `=` | Aumentar volume |
| `-` | Diminuir volume |
| `M` | Alternar Mudo |
| `Espaço` | Alternar Play / Pause |

## Estrutura do Projeto

```text
.
├── app.py                     # Backend aiohttp, cliente webOS (wss://) e Wake-on-LAN
├── deploy/
│   └── lg-remote.service      # Unidade systemd de exemplo para rodar em segundo plano
├── static/
│   ├── index.html             # Estrutura do controle remoto web
│   ├── style.css              # Estilo dark mode responsivo (desktop e mobile)
│   ├── app.js                 # Lógica de interface, Trackpad, IME e sincronização
│   ├── manifest.webmanifest   # Manifesto PWA
│   ├── sw.js                  # Service Worker
│   ├── icon.svg               # Ícone vetorial
│   ├── icon-192.png           # Ícone PWA 192x192
│   └── icon-512.png           # Ícone PWA 512x512
├── .env.example               # Modelo de configuração de ambiente
├── .gitignore
├── requirements.txt
└── README.md
```

## Roadmap / Melhorias Futuras

- [x] **Trackpad / Cursor Magic Remote:** área sensível ao toque/mouse na interface web enviando eventos `type:move` e cliques pelo socket de ponteiro da TV.
- [x] **Sincronização de estado:** exibir status real (online/standby, volume atual, mudo e app/entrada ativa) na interface.
- [x] **PWA para celular:** manifesto web para instalar como aplicativo na tela inicial.
- [x] **Serviço `systemd`:** arquivo de unidade pronto para rodar o servidor automaticamente em segundo plano no Linux / Raspberry Pi / servidor doméstico.
- [ ] **Versão APK standalone (fork):** aplicativo Android empacotado com Capacitor + ponte nativa Kotlin para rodar sem depender de servidor Python no PC.
