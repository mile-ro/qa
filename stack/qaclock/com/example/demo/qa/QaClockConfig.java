package com.example.demo.qa;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Map;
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
 * - POST /qa/clock?reset=true → 실제 시각으로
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

    @PostMapping("/qa/clock")
    public Map<String, String> set(@RequestParam(required = false) String at,
                                   @RequestParam(required = false) Boolean reset) {
        if (Boolean.TRUE.equals(reset) || at == null) offset = Duration.ZERO;
        else offset = Duration.between(Instant.now(), OffsetDateTime.parse(at).toInstant());
        return now();
    }

    @GetMapping("/qa/clock")
    public Map<String, String> now() {
        return Map.of("now", OffsetDateTime.ofInstant(Instant.now().plus(offset), ZoneOffset.ofHours(9)).toString(),
                "offsetMs", String.valueOf(offset.toMillis()));
    }
}
