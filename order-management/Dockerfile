# Backend-Image für Render (Free-Instanz mit 512 MB RAM und 0,1 CPU)
# Mit so wenig CPU entscheidet die Rechenzeit beim Start darüber, wie lange ein Besucher nach einer Pause wartet.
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
#   Anfragen viel Rechenzeit und Speicher; auf einer Instanz mit mehr CPU kann die Option entfallen
# - InitialRAMPercentage=25: rund 128 MB Heap von Beginn an. Mit dem Standard (8 MB bei 512 MB RAM)
#   passt der AOT-Cache nicht in den Heap, und die JVM startet ohne ihn
# - MaxRAMPercentage=60: höchstens rund 300 MB Heap, der Rest bleibt für Metaspace und Threads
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

# Render setzt PORT; das Profil "cloud" übernimmt ihn als server.port
EXPOSE 8080
ENTRYPOINT ["java", "-XX:AOTCache=app.aot", "-jar", "app.jar"]
