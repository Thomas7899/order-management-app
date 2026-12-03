# Backend-Image für Vercel (Container im Hobby-Plan, laut Vercel 2 GB RAM und 1 vCPU)
# Der Container fährt nach 5 Minuten ohne Anfrage herunter und startet beim nächsten Aufruf neu. Die Rechenzeit
# beim Start entscheidet, wie lange ein Besucher dann wartet, und sie zählt auf das CPU-Kontingent des Plans.
# Deshalb wird das Archiv entpackt und beim Bau ein AOT-Cache der JVM angelegt (siehe docs/DEPLOYMENT.md).

# ===== Build =====
FROM eclipse-temurin:25-jdk AS build
WORKDIR /app

# Abhängigkeiten zuerst laden, damit sie bei reinen Code-Änderungen im Cache bleiben
COPY .mvn .mvn
COPY mvnw pom.xml ./
RUN chmod +x mvnw && ./mvnw -B -q dependency:go-offline

COPY src src
RUN ./mvnw -B -q package -DskipTests

# In app.jar und lib/ zerlegen: Nur in dieser Form kann die JVM den AOT-Cache verwenden
RUN java -Djarmode=tools -jar target/order-management-0.0.1-SNAPSHOT.jar extract \
      --destination extracted --application-filename app.jar

# ===== Laufzeit =====
FROM eclipse-temurin:25-jre
WORKDIR /app

RUN useradd --system --uid 10001 app

# Gelten für den Trainingslauf und den Betrieb. Der AOT-Cache passt nur zu der JVM-Konfiguration,
# mit der er angelegt wurde, deshalb stehen die Optionen an einer Stelle.
# - UseSerialGC: wählt die JVM mit einer CPU ohnehin; fest eingestellt, damit der Trainingslauf denselben nutzt
# - TieredStopAtLevel=1: nur der schnelle JIT-Compiler. Der optimierende braucht beim Start und in den ersten
#   Anfragen viel Rechenzeit; ein Container lebt hier oft nur wenige Minuten, sodass sich das nicht auszahlt
# - InitialRAMPercentage=25: ein Viertel des Speichers als Heap von Beginn an. Ist der Anfangs-Heap zu klein
#   (unter etwa 16 MB), passt der AOT-Cache nicht hinein, und die JVM kann ihn nicht verwenden
# - MaxRAMPercentage=60: höchstens 60 % des Speichers als Heap, der Rest bleibt für Metaspace und Threads
# - UseCompactObjectHeaders: kompakte Objekt-Header sparen zusätzlich Heap
ENV JAVA_TOOL_OPTIONS="-XX:+UseCompactObjectHeaders -XX:+UseSerialGC -XX:TieredStopAtLevel=1 -XX:InitialRAMPercentage=25 -XX:MaxRAMPercentage=60 -Xss512k -XX:+ExitOnOutOfMemoryError"

COPY --from=build /app/extracted/lib lib
COPY --from=build /app/extracted/app.jar app.jar

# Trainingslauf: Die Anwendung startet einmal ohne Datenbank (Profil "aot-training") und beendet sich,
# sobald der Kontext steht. Die JVM schreibt dabei geladene und verknüpfte Klassen nach app.aot.
# -Xmx256m hält den Heap unabhängig von der Größe der Build-Maschine in der Größenordnung des Betriebs.
RUN java -Xmx256m -XX:AOTCacheOutput=app.aot -Xlog:aot=error \
      -Dspring.context.exit=onRefresh -Dspring.profiles.active=cloud,aot-training \
      -jar app.jar \
    && test -s app.aot && chmod a+r app.aot

USER app

# PORT ist im Vercel-Projekt auf 8080 gesetzt; das Profil "cloud" übernimmt ihn als server.port
EXPOSE 8080
ENTRYPOINT ["java", "-XX:AOTCache=app.aot", "-jar", "app.jar"]
