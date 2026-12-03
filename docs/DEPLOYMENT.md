# Deployment

Jeder Push bzw. Merge auf `main` wird automatisch deployt. Das Backend baut und veröffentlicht Vercel selbst, sobald der Commit auf `main` liegt. Das Frontend veröffentlicht GitHub Actions, wenn Backend-Tests, Frontend-Build und Frontend-Tests grün sind. Pull Requests werden nur geprüft, nicht deployt.

| Teil | Plattform | Name |
|------|-----------|------|
| Backend | Vercel (Hobby, Container) | Projekt `thomas-order-backend`, Region Frankfurt (`fra1`) |
| Datenbank | Neon (Free) | PostgreSQL mit pgvector, Region AWS eu-central-1 (Frankfurt) |
| Frontend | Netlify | Site `order-management-front` |

Alle drei Dienste sind im kostenlosen Plan. Dabei gilt:

- Das Backend fährt nach 5 Minuten ohne eingehende Anfrage herunter. Der erste Aufruf danach startet einen neuen Container; das dauert rund 10 Sekunden (siehe [Einschlafen und Kaltstart](#einschlafen-und-kaltstart)).
- Vercel erlaubt im Hobby-Plan pro Monat 4 Stunden aktive CPU-Zeit, 360 GB-Stunden Speicher und 1 Million Aufrufe, für alle Projekte des Kontos zusammen. Ist das Kontingent verbraucht, pausiert Vercel die Projekte, laut Dokumentation in der Regel für bis zu 30 Tage. Den Stand zeigt `npx vercel billing usage`.
- Der Hobby-Plan ist nur für private, nicht-kommerzielle Nutzung erlaubt. Der Container-Betrieb ist bei Vercel als Beta gekennzeichnet (Stand Dezember 2026).
- Die Datenbank schläft nach 5 Minuten ohne Abfrage ein und wacht beim nächsten Verbindungsaufbau in unter einer Sekunde wieder auf.
- Neon erlaubt im Free-Plan 1 GB Speicher und 100 CU-Stunden Rechenzeit pro Monat. Eine dauerhaft wache Datenbank würde rund 186 CU-Stunden verbrauchen, sie muss also einschlafen können.

---

## Automatischer Deploy

### Backend (Vercel, GitHub-Anbindung)

Das Vercel-Projekt ist mit diesem Repository verbunden. Für jeden Commit auf `main` baut Vercel das Image aus `order-management/Dockerfile` und schaltet es live, wenn der Bau gelungen ist; das dauert rund zwei Minuten. Vercel wartet dabei nicht auf die Tests in GitHub Actions. Ob ein Commit deployt wurde, zeigt der Status „Vercel“ am Commit in GitHub.

Andere Branches und Pull Requests deployt Vercel nicht (`git.deploymentEnabled` in `order-management/vercel.json`). Vorschau-Deploys hätten keine Zugangsdaten zur Datenbank und würden nicht starten.

Erneut deployen ohne neuen Commit: Vercel-Dashboard → Projekt → Deployments → beim letzten Deployment „Redeploy“.

### Frontend (GitHub Actions)

Der Workflow `.github/workflows/ci.yml` läuft bei jedem Push auf `main`:

1. `backend` und `frontend`: Tests und Produktions-Build; `image`: baut das Backend-Image und startet es mit den Grenzen des Containers bei Vercel (2 GB, 1 CPU)
2. `backend-live`: wartet, bis `/actuator/health` des Backends `UP` meldet
3. `deploy-frontend`: Produktions-Build und `netlify deploy --prod`

Erneut deployen ohne neuen Commit: GitHub → Actions → CI → „Run workflow“ auf `main`.

Benötigte Einstellung im Repository (GitHub → Settings → Secrets and variables → Actions):

| Art | Name | Inhalt |
|-----|------|--------|
| Secret | `NETLIFY_AUTH_TOKEN` | Netlify Personal Access Token (User settings → Applications → Personal access tokens) |

Setzen per CLI, ohne dass der Token im Terminal-Verlauf landet:

```bash
gh secret set NETLIFY_AUTH_TOKEN   # fragt den Wert ab
```

---

## Einschlafen und Kaltstart

Das Backend wird nicht künstlich wach gehalten: Es gibt keinen Ping und keinen geplanten Aufruf. Dass der Container ohne Anfragen herunterfährt, gehört zum Betriebsmodell von Vercel: Abgerechnet wird nur, was läuft.

Der erste Aufruf nach einer Pause ist deshalb ein Kaltstart. Vercel startet den Container, darin die JVM und die Anwendung. Gemessen am 3. Dezember 2026: 9 bis 11 Sekunden bis zur ersten Antwort, davon rund 7 Sekunden für den Start der Anwendung; ein bis zwei Sekunden später meldet der Health-Check `UP`. Vercel weist den Wert je Aufruf aus (`coldStartDurationMs` in `npx vercel logs function-invocations --json`).

Das Frontend ruft beim Öffnen sofort `/actuator/health` auf und weckt das Backend damit so früh wie möglich. Dauert die Antwort länger als 4 Sekunden, zeigt es den Hinweis „Der Server wird gerade gestartet“, bis das Backend antwortet. Direkt nach dem Start meldet der Health-Check noch kurz `OUT_OF_SERVICE` (Status 503), bis die Anwendung bereit ist; das Frontend fragt dann alle 5 Sekunden erneut.

Solange das Backend läuft, soll die Datenbank trotzdem einschlafen können. Dafür gilt im Profil `cloud`:

- `management.health.db.enabled=false` – der Health-Check fragt die Datenbank nicht ab.
- Der Verbindungspool hält keine Verbindung dauerhaft offen (`minimum-idle=0`, `idle-timeout` 2 Minuten) und schickt keine Keepalive-Abfragen (`keepalive-time=0`).

Der erste Aufruf nach einer Pause baut deshalb eine neue Datenbankverbindung auf und dauert etwa eine Sekunde länger. Ob die Datenbank wirklich einschläft, zeigt die Neon-Konsole unter Monitoring (Compute-Zeiten).

### Mehrere Container gleichzeitig

Treffen während eines Kaltstarts mehrere Anfragen gleichzeitig ein, startet Vercel für jede einen eigenen Container (beobachtet: fünf auf einmal). Später teilen sich die Anfragen die laufenden Container. Daraus folgt:

- Alles, was beim Start läuft (`DataLoader`, `DemoUserInitializer`, `OrderRequestBootstrap`, `ReviewInsightBootstrap`), läuft dann mehrfach parallel. Mit gefüllter Datenbank lesen diese Schritte nur. Eine leere Datenbank muss deshalb vor dem ersten Deploy lokal befüllt werden (siehe [Demo-Daten](#demo-daten)), sonst entstehen Daten doppelt.
- Mit `APP_AI_CLASSIFY_ON_START=true` (Standard) startet jeder neue Container die KI-Einordnung der Bewertungen, die bisher nur regelbasiert eingeordnet sind. Bei häufigen Kaltstarts kostet das entsprechend oft OpenAI-Aufrufe.
- Jeder Container hat einen eigenen Verbindungspool (höchstens 5 Verbindungen).
- Zustand im Speicher gilt nur je Container, zum Beispiel der Fortschritt einer laufenden KI-Einordnung. Anmeldungen sind nicht betroffen, weil alle Container denselben `JWT_SECRET` verwenden.

### Schneller Start (AOT-Cache)

Wie lange ein Kaltstart dauert, hängt vor allem davon ab, wie viel Rechenzeit der Start kostet. Dieselbe Rechenzeit zählt auf das CPU-Kontingent von Vercel, und zwar für jeden Container, der startet.

Das Dockerfile senkt die Rechenzeit so:

- Das Archiv wird in `app.jar` und `lib/` zerlegt (`java -Djarmode=tools … extract`).
- Beim Bau des Images startet die Anwendung einmal zur Probe, und die JVM legt dabei einen AOT-Cache an (`app.aot`, Java 25). Darin stehen die geladenen und verknüpften Klassen, die sonst bei jedem Start neu gelesen und geprüft würden. Der Probelauf nutzt das Profil `aot-training` und braucht keine Datenbank.
- Die JVM startet mit einem Viertel des Speichers als Heap (`InitialRAMPercentage=25`) und nur mit dem schnellen JIT-Compiler (`TieredStopAtLevel=1`).

Lokal gemessen (512 MB, eine CPU, ohne Datenbank): Der Start bis zum Health-Check kostet 6,5 bis 7 Sekunden Rechenzeit statt rund 49 Sekunden mit einem einzelnen Archiv und den Standardeinstellungen der JVM. Wie lange der Start mit den Grenzen von Vercel dauert, misst der CI-Job `image` bei jedem Lauf und schreibt es in die Zusammenfassung des Laufs.

Zu beachten:

- Der Cache passt nur zu der JVM-Konfiguration, mit der er angelegt wurde. Die Optionen stehen deshalb in `JAVA_TOOL_OPTIONS` im Dockerfile und gelten für Probelauf und Betrieb. Wer die Variable in Vercel überschreibt, muss alle Optionen von dort übernehmen.
- Passt der Cache nicht in den Heap, startet die JVM nicht (`Unable to use AOT cache`). Nötig sind etwa 16 MB Anfangs-Heap; `InitialRAMPercentage=25` ergibt bei 2 GB rund 512 MB. Der CI-Job `image` startet das Image im strengen Modus (`-XX:AOTMode=on`) und schlägt fehl, wenn der Cache nicht verwendet wird.
- `TieredStopAtLevel=1` verzichtet auf den optimierenden Compiler. Das spart beim Start und in den ersten Anfragen Rechenzeit, kostet aber Spitzenleistung. Ein Container lebt bei Vercel oft nur wenige Minuten, deshalb zahlt sich der optimierende Compiler selten aus.
- Beans, die beim Start auf die Datenbank zugreifen, lassen den Probelauf und damit den Bau des Images scheitern. Solche Zugriffe gehören in einen `ApplicationRunner` oder einen Listener für `ApplicationReadyEvent`; beide laufen im Probelauf nicht.

---

## Einrichtung

Einmalig nötig, wenn Backend oder Datenbank neu angelegt werden.

### 1. Datenbank (Neon)

1. Auf [neon.com](https://neon.com) ein Projekt anlegen: PostgreSQL 16 oder neuer, Region **AWS Europe Central 1 (Frankfurt)**.
2. Unter „Connect“ die Verbindungsdaten der Datenbank `neondb` ablesen. Die Adresse **ohne** `-pooler` im Hostnamen verwenden, denn Flyway und Hibernate brauchen eine direkte Verbindung.
3. Daraus die JDBC-Adresse bilden:

   ```
   jdbc:postgresql://ep-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require
   ```

Das Schema legt Flyway beim ersten Start selbst an, einschließlich der pgvector-Erweiterung (`V1__baseline_schema.sql`).

### 2. Backend (Vercel)

Alle Befehle im Ordner `order-management` ausführen. Dort liegt `vercel.json` (Container-Betrieb, Region Frankfurt, Deploys nur von `main`).

1. Auf [vercel.com](https://vercel.com) ein Konto im Hobby-Plan anlegen und anmelden: `npx vercel login`.
2. Projekt anlegen und den Ordner damit verknüpfen. `link` legt `.vercel/` und `.env.local` an; beide sind von Git ausgenommen:

   ```bash
   npx vercel project create thomas-order-backend
   npx vercel link --yes --project thomas-order-backend
   ```

3. Die Umgebungsvariablen aus der Tabelle unten für Production setzen. Die CLI fragt den Wert ab; für Zugangsdaten den Typ „Secret“ wählen:

   ```bash
   npx vercel env add DATABASE_URL --environment production
   ```

4. Die Demo-Daten lokal in die Datenbank schreiben (siehe [Demo-Daten](#demo-daten)).
5. Den Ordner des Backends als Root Directory eintragen und das Repository verbinden. Die Vercel-App in GitHub braucht dafür Zugriff auf das Repository (GitHub → Settings → Applications → Vercel → Configure → Repository access):

   ```bash
   npx vercel project update --root-directory order-management
   npx vercel git connect
   ```

   Produktions-Branch ist `main`. Der erste Deploy startet mit dem nächsten Commit dort.
6. Die Adresse prüfen: `https://thomas-order-backend.vercel.app`. Weicht sie ab, die URL in `order-management-frontend/src/environments/environment.prod.ts`, in `BACKEND_URL` in `.github/workflows/ci.yml`, in `OpenApiConfig` und in der README anpassen.

Seit das Root Directory gesetzt ist, funktioniert `npx vercel deploy` aus dem Ordner `order-management` nicht mehr; deployt wird über GitHub. Die übrigen Befehle (`env`, `logs`, `billing`) laufen weiter von dort.

### Konfiguration

| Umgebungsvariable | Wert |
|-------------------|------|
| `SPRING_PROFILES_ACTIVE` | `cloud` |
| `PORT` | `8080`. Ohne die Variable leitet Vercel Anfragen an Port 80, das Backend lauscht aber auf 8080 |
| `DATABASE_URL` | JDBC-Adresse von Neon mit `sslmode=require` |
| `DATABASE_USERNAME` / `DATABASE_PASSWORD` | Zugangsdaten von Neon |
| `JWT_SECRET` | Signaturschlüssel für Anmeldungen, mindestens 32 Zeichen, zum Beispiel aus `openssl rand -base64 48` |
| `OPENAI_API_KEY` | für die KI-Funktionen (ohne Schlüssel startet die App trotzdem) |
| `CORS_ALLOWED_ORIGINS` | optional; Standard im Profil `cloud` ist die Netlify-Domain inklusive Deploy-Previews |
| `APP_DEV_RESET_ON_START` | optional; Standard `false` – Daten bleiben bei Neustarts erhalten. Bei Vercel nie auf `true` setzen: Jeder Kaltstart würde die Daten neu erzeugen |
| `APP_DEV_GENERATE_EMBEDDINGS` | optional `true`, damit die semantische Suche nach einem Neuaufbau der Demo-Daten sofort funktioniert |

`JWT_SECRET` muss gesetzt sein. Ohne ihn erzeugt jeder Container beim Start einen eigenen zufälligen Schlüssel, und Anmeldungen gelten nur in dem Container, der sie ausgestellt hat.

Geänderte Variablen gelten erst ab dem nächsten Deploy.

Das Dockerfile begrenzt den Heap auf 60 % des Speichers (rund 1,2 GB der 2 GB). Die übrigen JVM-Optionen beschreibt der Abschnitt [Schneller Start](#schneller-start-aot-cache).

### Demo-Daten

Ist die Datenbank leer, simuliert das Backend nach dem Start ein Geschäftsjahr als Demo-Daten. Bei Vercel darf das nicht im Container passieren: Mehrere Container können gleichzeitig starten und würden die Daten mehrfach erzeugen. Das Backend schreibt die Daten deshalb einmal lokal in die Neon-Datenbank:

```bash
cd order-management
SPRING_PROFILES_ACTIVE=cloud \
DATABASE_URL="jdbc:postgresql://ep-xxxx.eu-central-1.aws.neon.tech/neondb?sslmode=require" \
DATABASE_USERNAME="..." DATABASE_PASSWORD="..." \
OPENAI_API_KEY="..." \
./mvnw spring-boot:run
```

Fertig ist es, wenn im Log `Demo data loaded in … s` erscheint. Dann den lokalen Prozess beenden. Das Backend auf Vercel findet die Daten beim nächsten Start vor.

### Prüfen

```bash
curl https://thomas-order-backend.vercel.app/actuator/health
curl https://thomas-order-backend.vercel.app/api/auth/demo-users
```

Im Ordner `order-management`:

```bash
npx vercel logs                        # Log der Anwendung
npx vercel logs function-invocations   # Aufrufe mit Dauer, Kaltstart und Speicher
npx vercel billing usage               # Verbrauch gegenüber dem Kontingent
```

---

## Frontend (Netlify)

Von Hand veröffentlichen (sonst übernimmt das der Workflow). Die API-Adresse für den Produktions-Build steht in `src/environments/environment.prod.ts`. `src/_redirects` leitet alle Routen auf `index.html` (Single-Page-App).

```bash
cd order-management-frontend
npm ci
npx ng build
netlify deploy --prod --dir=dist/order-management-frontend/browser --site 61edabe6-b160-4b89-b337-f51983aa9d94
```

---

## Checkliste für ein Release

1. CI auf dem Pull Request grün (Backend-Tests, Frontend-Build und -Tests, Bau und Start des Backend-Images)
2. Pull Request per Merge-Commit nach `main` mergen – der Deploy startet automatisch
3. Prüfen, dass der Status „Vercel“ am Merge-Commit grün ist und in GitHub → Actions `backend-live` und `deploy-frontend`
4. Anmeldung mit einem Demo-Zugang testen, z. B. `MREUTER` / `demo1234`
