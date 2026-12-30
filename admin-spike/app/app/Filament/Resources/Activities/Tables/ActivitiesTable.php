<?php

namespace App\Filament\Resources\Activities\Tables;

use Filament\Actions\BulkActionGroup;
use Filament\Actions\DeleteBulkAction;
use Filament\Actions\EditAction;
use Filament\Tables\Columns\TextColumn;
use Filament\Tables\Table;

class ActivitiesTable
{
    public static function configure(Table $table): Table
    {
        return $table
            ->defaultSort('date', 'desc')
            ->columns([
                TextColumn::make('date')->label('日期')
                    ->formatStateUsing(fn ($state) => $state->format('Y-m-d').'（'.['日', '一', '二', '三', '四', '五', '六'][$state->dayOfWeek].'）')
                    ->sortable(),
                TextColumn::make('start_time')->label('時段')
                    ->formatStateUsing(fn ($record) => substr($record->start_time, 0, 5).'–'.substr($record->end_time, 0, 5)),
                TextColumn::make('type')->label('類型')->badge()
                    ->color(fn ($state) => $state === '打球' ? 'success' : 'gray'),
                TextColumn::make('courts')->label('場地')->suffix(' 面'),
                TextColumn::make('registrations_count')->label('報名')->counts('registrations')
                    ->formatStateUsing(fn ($state, $record) => $state.' / '.($record->courts * 7)),
            ])
            ->recordActions([
                EditAction::make(),
            ])
            ->toolbarActions([
                BulkActionGroup::make([
                    DeleteBulkAction::make(),
                ]),
            ]);
    }
}
