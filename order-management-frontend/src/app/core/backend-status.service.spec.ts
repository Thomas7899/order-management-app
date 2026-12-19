import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  BackendStatusService, HEALTH_URL, MAX_RETRIES, RETRY_EVERY_MS, STARTING_HINT_AFTER_MS
} from './backend-status.service';

describe('BackendStatusService', () => {
  let http: HttpTestingController;
  let backend: BackendStatusService;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    backend = TestBed.inject(BackendStatusService);
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  it('zeigt keinen Hinweis, wenn das Backend sofort antwortet', () => {
    backend.wake();
    http.expectOne(HEALTH_URL).flush({ status: 'UP' });
    vi.advanceTimersByTime(STARTING_HINT_AFTER_MS);

    expect(backend.ready()).toBe(true);
    expect(backend.starting()).toBe(false);
  });

  it('meldet den Start, wenn die Antwort auf sich warten lässt', () => {
    backend.wake();
    const request = http.expectOne(HEALTH_URL);
    vi.advanceTimersByTime(STARTING_HINT_AFTER_MS);
    expect(backend.starting()).toBe(true);
    expect(backend.ready()).toBe(false);

    request.flush({ status: 'UP' });
    expect(backend.starting()).toBe(false);
    expect(backend.ready()).toBe(true);
  });

  it('versucht es nach Fehlern und fremden Antworten erneut', () => {
    backend.wake();
    http.expectOne(HEALTH_URL).flush(null, { status: 502, statusText: 'Bad Gateway' });
    vi.advanceTimersByTime(RETRY_EVERY_MS);
    expect(backend.starting()).toBe(true);

    // Zwischenseite des Hosters statt der Antwort der Anwendung
    http.expectOne(HEALTH_URL).flush({ message: 'Service wird gestartet' });
    vi.advanceTimersByTime(RETRY_EVERY_MS);
    expect(backend.ready()).toBe(false);

    http.expectOne(HEALTH_URL).flush({ status: 'UP' });
    expect(backend.ready()).toBe(true);
    expect(backend.starting()).toBe(false);
  });

  it('gibt nach der Höchstzahl an Versuchen auf', () => {
    backend.wake();
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      http.expectOne(HEALTH_URL).error(new ProgressEvent('error'));
      vi.advanceTimersByTime(RETRY_EVERY_MS);
    }
    expect(backend.starting()).toBe(false);
    expect(backend.ready()).toBe(false);
  });

  it('ruft das Backend nur einmal auf', () => {
    backend.wake();
    backend.wake();
    expect(http.match(HEALTH_URL).length).toBe(1);
  });
});
