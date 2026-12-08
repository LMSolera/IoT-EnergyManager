# Painel de Energia Limpa (HTML/CSS/JS + Node + SQLite)

## Estrutura
- `server.js`: servidor Node (arquivos estáticos, API, login, histórico). Sem Express: só `http` e `node:sqlite`.
- `public/`: `index.html`, `style.css`, `app.js` (painel).
- `painel.db`: banco SQLite criado na primeira execução (usuários, sessões, configurações, histórico).

## Requisitos
Node.js 22.5 ou superior. Nas versões 22.5 a 22.12, inicie com `node --experimental-sqlite server.js`.

## Executar
```
npm install
npm start
```
Na primeira execução é criado o usuário `admin` e a senha aparece no console (ou use `ADMIN_PASSWORD=...`).
Outros usuários: `node server.js add-user <usuario> <senha>`.
Abra http://localhost:3000, entre e preencha **ID do sistema** e **Código da placa** (o mesmo `ID_SISTEMA` e `TOKEN` do firmware).

## Como os dados fluem
- **Ao vivo e comandos:** o navegador conecta direto ao broker (mqtt.js, wss). O comando leva o código da placa; o ESP o valida.
- **Histórico:** o servidor assina `energia/<ID>/estado` no broker e grava 1 amostra/s no SQLite, mesmo com o painel fechado. O painel lê pela API.
- **Demonstração:** nada é enviado ao servidor nem gravado; o histórico existe só na memória da página.

## Variáveis de ambiente
`PORT` (3000), `DB_FILE`, `BROKER_URL` (mqtt://broker.hivemq.com:1883), `ADMIN_PASSWORD`, `RETENTION_DAYS` (30), `MQTT_DISABLED`.

## Segurança (resumo)
Senhas com scrypt + sal; sessão em cookie HttpOnly/SameSite=Strict (30 dias); limite de 5 tentativas de login por minuto por IP.
Use HTTPS na frente do servidor (proxy reverso) fora da rede local e adicione `Secure` ao cookie. O código da placa fica salvo no banco em texto simples, porque o navegador precisa dele para enviar comandos.
