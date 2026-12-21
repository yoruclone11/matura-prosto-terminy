# Matura Prosto! – terminy egzaminów

Publiczne repozytorium z jednym plikiem, który czyta aplikacja **Matura Prosto!**: [`terminy.json`](terminy.json) – daty egzaminu ósmoklasisty i matury (licznik „Do matury / Do egzaminu ósmoklasisty”). Plik aktualizuje automat oparty o GitHub Actions, **bez AI**: zwykły skrypt Node.js (`sprawdz.mjs`), który raz na jakiś czas czyta oficjalny „Komunikat o harmonogramie egzaminów” dyrektora CKE.

Aplikacja pobiera plik z adresu:

```
https://raw.githubusercontent.com/yoruclone11/matura-prosto-terminy/main/terminy.json
```

(a gdy go nie ma – z własnej kopii wbudowanej w aplikację). Zmiana daty tutaj działa w aplikacji od razu, bez nowej wersji.

## Co robi skrypt

1. Ustala rok docelowy: po 1 czerwca roku Y jest to Y+1, wcześniej – bieżący rok (ten rok jest też sprawdzany ponownie pod kątem aktualizacji komunikatu).
2. Czyta `robots.txt` i pobiera tylko to, na co pozwala. Głównym źródłem jest [egzaminy.gov.pl](https://egzaminy.gov.pl/egzamin-osmoklasisty/harmonogram) (robots.txt zezwala); `cke.gov.pl` blokuje ogólne boty, więc jest używany tylko, gdyby `robots.txt` to dopuszczał. Uczciwy User-Agent: `MaturaProstoTerminy/1.0 (+https://github.com/yoruclone11/matura-prosto-terminy)`. Kilka żądań na uruchomienie, limit czasu, jedna ponowna próba.
3. Znajduje link do PDF-a po tekście („Komunikat o harmonogramie egzaminów w RRRR r.”) lub nazwie pliku – nigdy po zapisanym na stałe adresie (CKE zmienia adresy co roku).
4. Odczytuje terminy wyrażeniami regularnymi i sprawdza spójność (daty „podstawowe”, od nich zależy licznik): rok w nagłówku, dzień tygodnia zgodny z datą, 3 egzaminy E8 w terminie głównym (polski, matematyka, język obcy), matura zaczyna się od języka polskiego (poziom podstawowy), wszystkie daty w maju roku docelowego, godzina 9:00.
5. Odczytuje też **daty dodatkowe** do pola `dates` (FAQ „O egzaminie” w aplikacji – patrz niżej). Jeśli któregoś pola nie da się odczytać lub nie przechodzi walidacji (rok, miesiąc, dzień tygodnia), jest **pomijane z ostrzeżeniem w logu** i nie blokuje aktualizacji dat podstawowych ani nie zakłada Issue. Issue zakłada wyłącznie błąd dat podstawowych (jak dotąd).
6. Wynik:
   - poprawny i **inny** niż w `terminy.json` – aktualizuje daty (inne lata zostają),
   - poprawny i taki sam – zmienia tylko pole `checked`,
   - komunikatu jeszcze nie ma – zmienia tylko `checked` (kod wyjścia 0),
   - cokolwiek podejrzanego (ostrzeżenia parsera, niezgodności, zmieniona strona, blokada robots.txt, błąd sieci) – **nie rusza dat** i zakłada GitHub Issue z opisem po polsku. Po 1 września, gdy brakuje dat na rok docelowy, powstaje Issue „CKE nie opublikowało jeszcze harmonogramu na RRRR”.

## Kiedy sprawdza (godz. 06:17 UTC)

Ustawowy termin ogłoszenia harmonogramu to **20 sierpnia** (art. 9a ust. 2 pkt 10 lit. a ustawy o systemie oświaty). W latach 2017–2027 CKE nigdy się nie spóźniło (20.08 w 6 latach, 19.08 w 2, 17.08, 11.08 i rekordowo 6.08.2019). Aktualizacje po publikacji zdarzały się m.in. 29.08.2017, 22.12.2020, 10.10.2022, 27.09.2023, 31.01.2025.

| Data | Po co |
|---|---|
| 8 sierpnia | najwcześniej (rekord: 6.08) – jeśli nic nie ma, kończy się cicho |
| 21 sierpnia | typowo – termin ustawowy minął |
| 1 września | ostatnie sprawdzenie z zapasem 11 dni; brak komunikatu = Issue |
| 15 października | późne aktualizacje (np. 10.10.2022) |
| 5 lutego | aktualizacje z grudnia/stycznia (22.12.2020, 31.01.2025) |
| 1. dnia każdego miesiąca | „tętno”: GitHub wyłącza harmonogramy w publicznych repozytoriach po 60 dniach bez aktywności, a zapis pola `checked` jest taką aktywnością |

Uruchomienie następuje też po wypchnięciu zmian w `sprawdz.mjs` lub w workflow oraz ręcznie.

## Ręczne uruchomienie

GitHub → zakładka **Actions** → „Sprawdź harmonogram CKE” → **Run workflow**. Lokalnie (Node 20+): `npm ci`, `npm test`, `node sprawdz.mjs --dry` (podgląd bez zapisu).

## Ręczna poprawka dat

Gdy automat się pomyli lub CKE zmieni termin, a skrypt jeszcze tego nie odczytał: otwórz [`terminy.json`](terminy.json) na GitHubie, kliknij ołówek (edytor w przeglądarce), popraw pole `start` (format `RRRR-MM-DDTGG:MM:00+02:00`, czas polski) i zatwierdź zmianę na `main`. Aplikacja pobierze nową wartość przy następnym uruchomieniu. Sprawdź też Issues – po poprawce można je zamknąć.

## Format `terminy.json`

`updated` – kiedy zmieniono daty, `checked` – kiedy automat ostatnio zajrzał, `source` – adres PDF-a, `e8` i `matura` – listy wpisów `{ year, start, label, first, dates? }` (po jednym na rok; starsze lata mogą zostać). `year`, `start`, `label`, `first` to pola podstawowe (licznik); `dates` jest opcjonalne – stare pliki bez niego działają jak dotąd.

### Pole `dates` (do FAQ w aplikacji)

Daty zapisane jako `RRRR-MM-DD` albo, gdy komunikat podaje godzinę, `RRRR-MM-DDTGG:MM:00+02:00` (czas polski). Wszystkie pola są opcjonalne; aplikacja podstawia je w odpowiedziach FAQ, a brakujące zdania pomija.

| E8 (`e8[].dates`) | znaczenie |
|---|---|
| `polski`, `matematyka`, `obcy` | termin główny (maj), z godziną |
| `dodatkowy.polski`, `.matematyka`, `.obcy` | termin dodatkowy (czerwiec), z godziną |
| `wyniki` | ogłoszenie wyników (lipiec) |

| Matura (`matura[].dates`) | znaczenie |
|---|---|
| `polski`, `matematyka`, `obcy` | część pisemna, poziom podstawowy (polski, matematyka, pierwszy język obcy), z godziną |
| `rozszerzoneOd`, `pisemneDo` | pierwszy dzień po języku obcym i ostatni dzień części pisemnej w maju |
| `ustneOd`, `ustneDo` | okres części ustnej w terminie głównym (od pierwszego do ostatniego dnia, wszystkie przedmioty) |
| `dodatkowy.od`, `.do`, `.ustneOd`, `.ustneDo` | termin dodatkowy (czerwiec): część pisemna i ustna |
| `poprawkowa` (z godziną), `poprawkowaUstna`, `poprawkowaMiejsce` | termin poprawkowy (sierpień); `poprawkowaMiejsce` = do kiedy OKE ogłasza miejsce egzaminu |
| `wyniki`, `wynikiPoprawkowa` | ogłoszenie wyników (termin główny i dodatkowy / poprawkowy) |

Daty, których **nie ma** w komunikacie o harmonogramie (np. terminy deklaracji, opłat, dostosowań z dokumentów „Informacja o sposobie organizacji…”), nie są tu zapisywane – aplikacja ma je ręcznie w treści FAQ.

Źródło danych: komunikaty dyrektora Centralnej Komisji Egzaminacyjnej (egzaminy.gov.pl). To projekt niezależny, nieoficjalny.
