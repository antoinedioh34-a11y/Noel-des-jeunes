# Noël des jeunes — billetterie en ligne

Application de billetterie pour la Paroisse Saint Joseph Ouvrier de Sibassor (Kaolack). Le site public, les commandes, les paiements Wave, les tickets PDF/QR, l’administration et le contrôle à l’entrée sont réunis dans une application Next.js.

## Prérequis

- Node.js 20.9 ou supérieur et npm.
- PostgreSQL 14 ou supérieur (local ou hébergé).
- Une clé Wave Checkout délivrée par le portail professionnel Wave pour accepter les paiements réels.
- Un domaine HTTPS en production. L’URL de retour Wave doit être publiquement accessible en HTTPS.

## Installation locale

1. Installer les dépendances :

   ```bash
   npm install
   ```

2. Créer une base PostgreSQL `noel_des_jeunes`, puis copier `.env.example` vers `.env` et renseigner `DATABASE_URL`, `APP_URL` et `AUTH_SECRET`.

   Générer un secret d’application aléatoire d’au moins 32 caractères. Ne pas le partager ni le committer.

3. Créer les tables et les paramètres de l’événement :

   ```bash
   npx prisma migrate dev --name init
   npm run db:seed
   ```

   Le seed configure les catégories Prévente (1 000 FCFA) et Entrée (1 500 FCFA), ainsi que la date initiale du 26 décembre 2026 à 20 h. Les prix et paramètres de l’événement se changent ensuite depuis l’administration.

4. Créer le premier compte administrateur avec un mot de passe d’au moins 12 caractères :

   ```bash
   npm run admin:create -- organisateur@exemple.sn "un-mot-de-passe-long" "Organisateur"
   ```

5. Lancer l’application :

   ```bash
   npm run dev
   ```

   Pages : `/` (site public), `/admin` (administration), `/controle` (validation à l’entrée), `/retrouver` (récupération des tickets).

## Configuration Wave

1. Dans le portail professionnel Wave, créer une clé API ayant accès à Checkout et la conserver comme secret d’environnement `WAVE_API_KEY`. Ne jamais la placer dans le navigateur ou dans un fichier versionné.
2. Définir `APP_URL` sur l’URL publique HTTPS du site.
3. Si la clé Wave exige la signature des requêtes sortantes, renseigner le secret remis par Wave dans `WAVE_REQUEST_SIGNING_SECRET`. Le serveur signera chaque requête selon la documentation Checkout Wave.
4. La commande est créée en attente puis le client est envoyé vers `wave_launch_url`. L’écran de retour interroge le serveur, qui vérifie la session auprès de `GET /v1/checkout/sessions/:id`. Seul un paiement Wave dont le statut est `succeeded`, le checkout `complete`, la devise `XOF`, le montant exact et la référence client correspondante déclenche la génération des billets. Une URL de succès n’est jamais considérée comme preuve de paiement.
5. L’endpoint de notification prévu est `POST /api/wave/webhook`. Il rejette toute notification sans `Wave-Signature` valide (HMAC-SHA256 `t=...,v1=...`, fenêtre temporelle limitée), puis vérifie à nouveau la session auprès de Wave. Renseigner `WAVE_WEBHOOK_SECRET` uniquement si Wave a activé pour votre compte une notification utilisant cette signature et les identifiants de session acceptés par l’endpoint. La documentation publique Checkout consultée décrit l’API de récupération de session et la signature des requêtes API ; vérifiez avec Wave les modalités de livraison/signature des notifications pour votre contrat. Le contrôle serveur de session reste la source de vérité.
6. Tant qu’aucune clé n’est configurée, l’application indique clairement que l’achat n’est pas disponible et ne simule aucun paiement.

Les redirections Wave exigent HTTPS, y compris pour un test depuis un téléphone. Pour les essais locaux, utilisez une URL de prévisualisation HTTPS ou un tunnel HTTPS approuvé.

## Variables d’environnement

| Variable | Obligatoire | Description |
| --- | --- | --- |
| `DATABASE_URL` | Oui | URL PostgreSQL Prisma |
| `APP_URL` | Oui | URL de base publique, HTTPS en production |
| `AUTH_SECRET` | Oui | Secret aléatoire (32 caractères minimum) pour les sessions et QR |
| `WAVE_API_KEY` | Pour les ventes | Clé Wave Checkout serveur |
| `WAVE_REQUEST_SIGNING_SECRET` | Selon la clé Wave | Signature des requêtes sortantes, si activée |
| `WAVE_WEBHOOK_SECRET` | Selon le canal webhook Wave | Secret de vérification des notifications signées |

Voir `.env.example` pour le modèle sans secret.

## Paiements, billets et contrôle

- Une commande conserve le prix unitaire appliqué et les informations de chaque bénéficiaire avant l’appel Wave.
- Les confirmations sont idempotentes ; la génération des billets et le paiement sont enregistrés dans une transaction PostgreSQL.
- Chaque ticket a un numéro séquentiel `NDJ-AAAA-000001` et un jeton QR HMAC dont seule l’empreinte est stockée.
- Le PDF A6 est généré à la demande et protégé par une preuve d’accès de commande. Pour retrouver les billets, l’acheteur fournit la référence de commande et le numéro de téléphone.
- Le scan et la recherche manuelle à l’entrée marquent atomiquement un ticket valide comme utilisé. Un second scan est rejeté.
- Le taux de requêtes sensible est limité en mémoire par instance. Pour un déploiement multi-instance, ajoutez également une limitation partagée (par exemple à la couche proxy/WAF ou via Redis).

## Administration et déploiement

- `ADMIN` peut modifier les informations de l’événement et tarifs, exporter le CSV et créer des comptes.
- `ORGANIZER` accède au tableau de bord et aux réglages.
- `CHECK_IN` ne peut que vérifier et marquer les tickets utilisés.
- Les mots de passe sont hachés avec bcrypt ; les sessions sont des cookies HTTP-only, SameSite strict et Secure en production.
- Pour déployer, fournir les variables d’environnement dans le gestionnaire de secrets de l’hébergeur, exécuter `npx prisma migrate deploy`, puis `npm run build` et `npm start`.
- Utiliser un PostgreSQL persistant et sauvegardé. Le stockage PDF est à la demande : aucun fichier temporaire n’est nécessaire sur l’instance.

## Commandes utiles

```bash
npm run typecheck
npm run lint
npm run build
npm run db:seed
```

Le compte de contrôle QR requiert un navigateur compatible caméra et une origine HTTPS. La saisie du numéro du ticket reste disponible si la caméra n’est pas accessible.
