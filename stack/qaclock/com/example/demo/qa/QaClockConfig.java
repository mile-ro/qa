package com.example.demo.qa;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Map;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * QA 전용. 백엔드 코드를 바꾸지 않고 서버 시각을 옮기려고, 실행할 때만 classpath 에 끼워 넣는다(loader.path).
 * - 앱의 Clock 빈(systemUTC)보다 @Primary 인 이 시계가 주입된다
 * - POST /qa/clock?at=2026-12-25T00:00:00+09:00  → 그 시각부터 실제 시간처럼 흐른다
 * - POST /qa/clock?reset=true → 실제 시각으로. 단 환경변수 QA_RESET_AT 이 있으면 그 시각으로(12/25 0시가 실제로 지난 뒤에도 수집 중으로 돌리려고)
 * - 응답 Date 헤더도 이 시계로 붙인다(운영은 Date 헤더 = 서버 시계, 프론트는 Date 헤더로 serverNow 를 맞춰요)
 * /qa 는 /api 밖이라 쓰기 제한·프론트 프록시와 관계없다. 로컬 QA 컨테이너에만 쓴다
 */
@Configuration
@RestController
public class QaClockConfig {

    static volatile Duration offset = Duration.ZERO;

    static final class ShiftClock extends Clock {
        private final ZoneId zone;
        ShiftClock(ZoneId zone) { this.zone = zone; }
        @Override public ZoneId getZone() { return zone; }
        @Override public Clock withZone(ZoneId z) { return new ShiftClock(z); }
        @Override public Instant instant() { return Instant.now().plus(offset); }
    }

    @Bean
    @Primary
    public Clock qaClock() {
        return new ShiftClock(ZoneOffset.UTC);
    }

    @Bean
    @Order(Ordered.HIGHEST_PRECEDENCE)
    public Filter qaDateHeader() {
        return (req, res, chain) -> {
            if (res instanceof HttpServletResponse http) http.setDateHeader("Date", Instant.now().plus(offset).toEpochMilli());
            chain.doFilter(req, res);
        };
    }

    @PostMapping("/qa/clock")
    public Map<String, String> set(@RequestParam(required = false) String at,
                                   @RequestParam(required = false) Boolean reset) {
        String base = System.getenv("QA_RESET_AT");
        if (Boolean.TRUE.equals(reset) || at == null) {
            // 분 단위로 내려서 옮겨요: 쓰기 제한(분마다 새 칸)의 분 경계가 실제 시각과 같아야 테스트의 「다음 분까지 기다리기」가 맞아요
            offset = base == null || base.isBlank() ? Duration.ZERO
                : Duration.ofMinutes(Math.floorDiv(Duration.between(Instant.now(), OffsetDateTime.parse(base).toInstant()).toMillis(), 60_000L));
        } else offset = Duration.between(Instant.now(), OffsetDateTime.parse(at).toInstant());
        return now();
    }

    @GetMapping("/qa/clock")
    public Map<String, String> now() {
        return Map.of("now", OffsetDateTime.ofInstant(Instant.now().plus(offset), ZoneOffset.ofHours(9)).toString(),
                "offsetMs", String.valueOf(offset.toMillis()));
    }
}
