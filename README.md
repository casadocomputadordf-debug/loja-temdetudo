# Loja TemDeTudo — Dropshipping 100% Automatizada com IA

Loja própria completa construída em **Node.js + SQLite nativo**, pronta para rodar localmente ou em servidor na nuvem.

## O que está incluído
1. **Loja Virtual (`http://localhost:3000`):**
   - Catálogo generalista com busca, filtros por categoria e ordenação.
   - Carrinho lateral com barra de Frete Grátis e cupons (`BEMVINDO10`, `VIP15`).
   - Checkout completo com preenchimento automático de CEP (ViaCEP), **Pix com 5% OFF** (integrável ao Mercado Pago real ou modo simulação) e Cartão.
   - Rastreamento de pedidos em tempo real e **Chat Atendente IA 24/7**.
2. **Painel Admin & Central de Robôs (`http://localhost:3000/admin`):**
   - Senha padrão: `admin123` (altere em `.env`).
   - **Robô 1 (Caçador de Tendências):** descobre novos produtos virais, calcula margem e publica automaticamente na loja.
   - **Robô 2 (Criador de Campanhas):** gera roteiros de Reels/TikTok, anúncios Meta Ads e mensagens de WhatsApp.
   - **Robô 3 (Fulfillment & WhatsApp):** ao confirmar pagamento, despacha automaticamente ao fornecedor, gera rastreio e envia notificação via Evolution API (quando configurada).
   - **Agendador Diário (`node-cron`):** roda automaticamente todo dia às `08:00` (configurável direto no painel).

## Como iniciar
Clique duas vezes em `iniciar_loja.bat` ou rode no terminal:
```powershell
cd C:\Users\adm\Documents\loja-temdetudo
node server.js
```

## Como ativar em produção (100% real)
No próprio painel em **Configurações & APIs**, preencha:
- **Gemini API Key** (gratuita em https://aistudio.google.com/apikey) para geração ilimitada de produtos, campanhas e atendimento IA.
- **Mercado Pago Access Token** (CPF ou CNPJ) para Pix real caindo direto na sua conta.
- **Evolution API** (opcional) para disparo automático de mensagens no seu WhatsApp.
