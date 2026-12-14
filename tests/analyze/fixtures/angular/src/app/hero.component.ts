import { ChangeDetectionStrategy, Component, ContentChild, ElementRef, OnInit, ViewChild } from '@angular/core';
import { Observable, of } from 'rxjs';
import { HeroService } from './hero.service';

@Component({
  selector: 'app-hero',
  standalone: false,
  templateUrl: './hero.component.html',
  styleUrls: ['./hero.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HeroComponent implements OnInit {
  @ViewChild('box') box?: ElementRef;
  @ContentChild('tpl') tpl?: ElementRef;
  heroes$: Observable<string[]> = of([]);
  constructor(private service: HeroService) {}
  ngOnInit(): void {}
  ngOnDestroy(): void {}
}
